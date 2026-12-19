//! A minimal butlerd client over the daemon's stdio transport.
//!
//! `butler daemon --json --transport stdio` speaks newline-delimited JSON-RPC
//! 2.0 on stdin/stdout. The stdio transport needs no `Meta.Authenticate` and
//! opens no TCP port, which keeps the launcher out of the Windows firewall and
//! avoids the handshake parsing that the TCP transport requires.
//!
//! Messages are one of three shapes:
//! - a response (has `id`, no `method`),
//! - a notification (has `method`, no `id`),
//! - a server-initiated request (has both `id` and `method`); it must be
//!   answered or butlerd waits forever.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{broadcast, oneshot, Mutex};

use super::binary;

const LOG_LIMIT: u64 = 4 * 1024 * 1024;

struct Inner {
    stdin: Mutex<ChildStdin>,
    child: Mutex<Option<Child>>,
    pending: Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>,
    next_id: AtomicU64,
    alive: AtomicBool,
    events: broadcast::Sender<(String, Value)>,
}

/// A live connection to one butlerd process. Cloning is cheap; all clones
/// share the same stdin, pending calls and event stream.
#[derive(Clone)]
pub struct Butlerd {
    inner: Arc<Inner>,
}

impl Butlerd {
    /// Spawns butlerd and verifies the connection with `Version.Get`.
    pub async fn start(app: &AppHandle, bin: &Path) -> Result<Self, String> {
        let data_dir = app
            .path()
            .app_data_dir()
            .unwrap_or_else(|_| std::env::temp_dir())
            .join("itch");
        tokio::fs::create_dir_all(&data_dir)
            .await
            .map_err(|e| format!("could not create {}: {e}", data_dir.display()))?;
        let db_path = data_dir.join("butler.db");
        let log_path = data_dir.join("butlerd.log");
        if std::fs::metadata(&log_path).map(|m| m.len() > LOG_LIMIT).unwrap_or(false) {
            let _ = std::fs::remove_file(&log_path);
        }

        let user_agent = format!("EfxlveLauncher/{}", env!("CARGO_PKG_VERSION"));
        let mut command = Command::new(bin);
        command
            .arg("daemon")
            .arg("--json")
            .arg("--transport")
            .arg("stdio")
            .arg("--dbpath")
            .arg(&db_path)
            .arg("--address")
            .arg("https://itch.io")
            .arg("--user-agent")
            .arg(&user_agent)
            .arg("--destiny-pid")
            .arg(std::process::id().to_string())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // Game payloads are fetched by butlerd (Go's net/http honours
        // HTTP(S)_PROXY), so pointing it at the loopback proxy puts itch.io
        // installs and updates under the same bandwidth cap as every other store.
        crate::download_limit::configure_child(&mut command);
        #[cfg(windows)]
        {
            // GUI launcher: never flash a console window for the daemon.
            command.creation_flags(0x08000000);
        }

        let mut child = command
            .spawn()
            .map_err(|e| format!("could not start butlerd: {e}"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "butlerd stdin was not piped".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "butlerd stdout was not piped".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "butlerd stderr was not piped".to_string())?;

        let (events, _) = broadcast::channel(256);
        let inner = Arc::new(Inner {
            stdin: Mutex::new(stdin),
            child: Mutex::new(Some(child)),
            pending: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            alive: AtomicBool::new(true),
            events,
        });
        let client = Self {
            inner: Arc::clone(&inner),
        };

        let log_for_stderr = log_path.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                append_log(&log_for_stderr, &line);
            }
        });
        tokio::spawn(read_loop(Arc::clone(&inner), stdout, log_path.clone()));

        // A daemon that cannot answer the simplest call is not usable. The
        // version probe also flushes the first database migration before the
        // UI starts asking for a profile.
        match client
            .call_timeout("Version.Get", json!({}), Duration::from_secs(20))
            .await
        {
            Ok(_) => Ok(client),
            Err(error) => {
                client.shutdown().await;
                Err(format!(
                    "butlerd did not answer: {error} (log: {})",
                    log_path.display()
                ))
            }
        }
    }

    /// Sends one request and waits for its response.
    pub async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        self.call_inner(method, params, None).await
    }

    /// Sends one request with a deadline. The pending slot is removed on
    /// timeout so a late response cannot resolve a later call.
    pub async fn call_timeout(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        self.call_inner(method, params, Some(timeout)).await
    }

    async fn call_inner(
        &self,
        method: &str,
        params: Value,
        timeout: Option<Duration>,
    ) -> Result<Value, String> {
        if !self.is_alive() {
            return Err("butlerd is not running".to_string());
        }
        let id = self.inner.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        self.inner.pending.lock().await.insert(id, tx);

        let request = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        if let Err(error) = write_json(&self.inner, &request).await {
            self.inner.pending.lock().await.remove(&id);
            return Err(error);
        }

        let received = match timeout {
            Some(limit) => match tokio::time::timeout(limit, rx).await {
                Ok(value) => value,
                Err(_) => {
                    self.inner.pending.lock().await.remove(&id);
                    return Err(format!("butlerd {method} timed out"));
                }
            },
            None => rx.await,
        };
        match received {
            Ok(result) => result,
            Err(_) => Err("butlerd connection closed".to_string()),
        }
    }

    /// Notifications from the daemon (`Progress`, `TaskStarted`, …).
    pub fn subscribe(&self) -> broadcast::Receiver<(String, Value)> {
        self.inner.events.subscribe()
    }

    pub fn is_alive(&self) -> bool {
        self.inner.alive.load(Ordering::SeqCst)
    }

    /// Stops the daemon. The `--destiny-pid` flag is the backstop when the
    /// launcher itself exits without running this.
    pub async fn shutdown(&self) {
        self.inner.alive.store(false, Ordering::SeqCst);
        let child = self.inner.child.lock().await.take();
        if let Some(mut child) = child {
            let _ = child.start_kill();
            let _ = tokio::time::timeout(Duration::from_secs(3), child.wait()).await;
        }
        let mut pending = self.inner.pending.lock().await;
        for (_, tx) in pending.drain() {
            let _ = tx.send(Err("butlerd stopped".to_string()));
        }
    }
}

async fn read_loop(
    inner: Arc<Inner>,
    stdout: tokio::process::ChildStdout,
    log_path: PathBuf,
) {
    let mut lines = BufReader::new(stdout).lines();
    loop {
        match lines.next_line().await {
            Ok(Some(line)) => {
                let line = line.trim();
                if !line.is_empty() {
                    handle_line(&inner, line, &log_path).await;
                }
            }
            _ => break,
        }
    }
    inner.alive.store(false, Ordering::SeqCst);
    let mut pending = inner.pending.lock().await;
    for (_, tx) in pending.drain() {
        let _ = tx.send(Err("butlerd exited".to_string()));
    }
    let _ = inner.events.send(("__exit".to_string(), Value::Null));
}

async fn handle_line(inner: &Arc<Inner>, line: &str, log_path: &PathBuf) {
    let message: Value = match serde_json::from_str(line) {
        Ok(value) => value,
        Err(error) => {
            append_log(
                log_path,
                &format!("unparsable butlerd line ({error}): {line}"),
            );
            return;
        }
    };

    let id = message.get("id").and_then(Value::as_u64);
    let method = message.get("method").and_then(Value::as_str);

    if let (Some(id), Some(method)) = (id, method) {
        let response = match server_request_result(method, &message["params"]) {
            Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
            Err(error) => json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": error },
            }),
        };
        let _ = write_json(inner, &response).await;
        return;
    }

    if let Some(id) = id {
        let sender = inner.pending.lock().await.remove(&id);
        if let Some(sender) = sender {
            if let Some(error) = message.get("error") {
                let code = error.get("code").and_then(Value::as_i64).unwrap_or(-1);
                let text = error
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown error");
                let _ = sender.send(Err(format!("butlerd error {code}: {text}")));
            } else {
                let _ = sender.send(Ok(message.get("result").cloned().unwrap_or(Value::Null)));
            }
        }
        return;
    }

    if let Some(method) = method {
        let params = message.get("params").cloned().unwrap_or(Value::Null);
        let _ = inner.events.send((method.to_string(), params));
    }
}

/// Interactive requests butlerd can send while a call is in flight. Only the
/// ones the launcher can answer without UI are handled here; the rest get a
/// JSON-RPC error so butlerd never hangs.
fn server_request_result(method: &str, _params: &Value) -> Result<Value, String> {
    match method {
        "Install.Locations.Scan.ConfirmImport" => Ok(json!({ "confirm": true })),
        other => Err(format!("no launcher handler for {other}")),
    }
}

async fn write_json(inner: &Arc<Inner>, value: &Value) -> Result<(), String> {
    let mut line = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    line.push(b'\n');
    let mut stdin = inner.stdin.lock().await;
    stdin
        .write_all(&line)
        .await
        .map_err(|e| format!("could not write to butlerd: {e}"))?;
    stdin
        .flush()
        .await
        .map_err(|e| format!("could not flush butlerd stdin: {e}"))
}

fn append_log(path: &PathBuf, line: &str) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        use std::io::Write;
        let _ = writeln!(
            file,
            "{} {}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0),
            line
        );
    }
}

/// One daemon per launcher. The daemon is single-tenant: two commands must
/// never start two processes against the same `butler.db`.
#[derive(Default)]
pub struct ItchState {
    daemon: Mutex<Option<Butlerd>>,
    start: Mutex<()>,
    /// Serializes installs so progress notifications cannot be attributed to
    /// the wrong game. The frontend has its own queue on top of this.
    pub install: Mutex<()>,
    /// The butlerd operation id of the install currently running.
    pub current_task: Mutex<Option<String>>,
    /// Game id → child pid for the games this launcher started.
    pub running: Mutex<HashMap<i64, u32>>,
}

impl ItchState {
    /// Returns a live daemon, downloading butler and starting it on first use.
    pub async fn client(&self, app: &AppHandle) -> Result<Butlerd, String> {
        let _guard = self.start.lock().await;
        let existing = self.daemon.lock().await.clone();
        if let Some(daemon) = existing {
            if daemon.is_alive() {
                return Ok(daemon);
            }
        }
        if let Some(old) = self.daemon.lock().await.take() {
            old.shutdown().await;
        }
        let bin = binary::ensure_binary(app).await?;
        let daemon = Butlerd::start(app, &bin).await?;
        *self.daemon.lock().await = Some(daemon.clone());
        Ok(daemon)
    }


}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_import_confirmation_is_answered_without_ui() {
        assert!(server_request_result("Install.Locations.Scan.ConfirmImport", &json!({})).is_ok());
        assert!(server_request_result("PickManifestAction", &json!({})).is_err());
        assert!(server_request_result("HTMLLaunch", &json!({})).is_err());
    }
}
