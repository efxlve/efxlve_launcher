//! Blizzard's version service and content CDN client.
//!
//! Version and CDN tables come from `*.version.battle.net` (falling back to the
//! old `*.patch.battle.net:1119` proxy). Every content request is content
//! addressed and retried across the CDN hosts the table lists.

use std::collections::HashMap;
use std::time::Duration;

use super::format::{hex_decode, EKey};

const USER_AGENT: &str = "efxlve-launcher";

#[derive(Debug, Clone, Default)]
pub(crate) struct Table {
    rows: Vec<HashMap<String, String>>,
}

impl Table {
    pub(crate) fn parse(text: &str) -> Result<Self, String> {
        let mut lines = text
            .lines()
            .map(|line| line.trim_end_matches('\r').trim())
            .filter(|line| !line.is_empty() && !line.starts_with("##"));
        let header_line = lines.next().ok_or("Blizzard table is empty")?;
        let columns: Vec<String> = header_line
            .split('|')
            .map(|cell| cell.split('!').next().unwrap_or(cell).trim().to_string())
            .collect();
        if columns.is_empty() {
            return Err("Blizzard table has no columns".into());
        }
        let mut rows = Vec::new();
        for line in lines {
            let cells: Vec<&str> = line.split('|').collect();
            let mut row = HashMap::new();
            for (index, column) in columns.iter().enumerate() {
                row.insert(column.clone(), cells.get(index).unwrap_or(&"").trim().to_string());
            }
            rows.push(row);
        }
        if rows.is_empty() {
            return Err("Blizzard table has no rows".into());
        }
        Ok(Self { rows })
    }

    pub(crate) fn rows(&self) -> &[HashMap<String, String>] {
        &self.rows
    }
}

fn cell<'a>(row: &'a HashMap<String, String>, key: &str) -> &'a str {
    row.get(key).map(String::as_str).unwrap_or("")
}

#[derive(Debug, Clone)]
pub(crate) struct VersionRow {
    pub region: String,
    pub build_config: String,
    pub cdn_config: String,
    pub key_ring: String,
    pub build_id: String,
    pub version: String,
    pub product_config: String,
}

#[derive(Debug, Clone)]
pub(crate) struct CdnRow {
    pub path: String,
    pub hosts: Vec<String>,
    pub servers: Vec<String>,
    pub config_path: String,
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| format!("HTTP client: {e}"))
}

async fn fetch_table(
    http: &reqwest::Client,
    product: &str,
    region: &str,
    kind: &str,
) -> Result<Table, String> {
    let urls = [
        format!("https://{region}.version.battle.net/v2/products/{product}/{kind}"),
        format!("http://{region}.patch.battle.net:1119/{product}/{kind}"),
    ];
    let mut last = String::new();
    for url in urls {
        match http.get(&url).send().await {
            Ok(response) if response.status().is_success() => match response.text().await {
                Ok(text) => match Table::parse(&text) {
                    Ok(table) => return Ok(table),
                    Err(error) => last = error,
                },
                Err(error) => last = error.to_string(),
            },
            Ok(response) => last = format!("{url}: HTTP {}", response.status()),
            Err(error) => last = format!("{url}: {error}"),
        }
    }
    Err(if last.is_empty() {
        format!("Blizzard {kind} table did not answer")
    } else {
        last
    })
}

pub(crate) async fn resolve_remote(
    product: &str,
    region: &str,
) -> Result<(VersionRow, CdnRow, CdnClient), String> {
    let http = http_client()?;
    let versions = fetch_table(&http, product, region, "versions").await?;
    let row = versions
        .rows()
        .iter()
        .find(|row| cell(row, "Region").eq_ignore_ascii_case(region))
        .or_else(|| versions.rows().first())
        .ok_or("versions table has no rows")?;
    let version = VersionRow {
        region: cell(row, "Region").to_string(),
        build_config: cell(row, "BuildConfig").to_ascii_lowercase(),
        cdn_config: cell(row, "CDNConfig").to_ascii_lowercase(),
        key_ring: cell(row, "KeyRing").to_ascii_lowercase(),
        build_id: cell(row, "BuildId").to_string(),
        version: cell(row, "VersionsName").to_string(),
        product_config: cell(row, "ProductConfig").to_ascii_lowercase(),
    };
    let cdns = fetch_table(&http, product, region, "cdns").await?;
    let cdn_row = cdns
        .rows()
        .iter()
        .find(|row| cell(row, "Name").eq_ignore_ascii_case(&version.region))
        .or_else(|| cdns.rows().iter().find(|row| cell(row, "Name").eq_ignore_ascii_case(region)))
        .or_else(|| cdns.rows().first())
        .ok_or("cdns table has no rows")?;
    let cdn = CdnRow {
        path: cell(cdn_row, "Path").trim_matches('/').to_string(),
        hosts: cell(cdn_row, "Hosts")
            .split_whitespace()
            .map(str::to_string)
            .collect(),
        servers: cell(cdn_row, "Servers")
            .split_whitespace()
            .map(str::to_string)
            .collect(),
        config_path: cell(cdn_row, "ConfigPath").trim_matches('/').to_string(),
    };
    let client = CdnClient::from_cdn(&http, &cdn)?;
    Ok((version, cdn, client))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Endpoint {
    pub origin: String,
    pub path: String,
    pub config_path: String,
}

impl Endpoint {
    fn config_url(&self, hash: &str) -> Result<String, String> {
        validate_hash(hash)?;
        Ok(format!(
            "{}/{}/config/{}/{}/{}",
            self.origin, self.path, &hash[..2], &hash[2..4], hash
        ))
    }

    fn product_config_url(&self, hash: &str) -> Result<String, String> {
        validate_hash(hash)?;
        Ok(format!(
            "{}/{}/{}/{}/{}",
            self.origin, self.config_path, &hash[..2], &hash[2..4], hash
        ))
    }

    fn data_url(&self, hash: &str) -> Result<String, String> {
        validate_hash(hash)?;
        Ok(format!(
            "{}/{}/data/{}/{}/{}",
            self.origin, self.path, &hash[..2], &hash[2..4], hash
        ))
    }

    fn index_url(&self, hash: &str) -> Result<String, String> {
        Ok(format!("{}.index", self.data_url(hash)?))
    }
}

fn validate_hash(hash: &str) -> Result<(), String> {
    if hash.len() != 32 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(format!("invalid Blizzard content hash {hash:?}"));
    }
    Ok(())
}

fn origin_of(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if !(raw.starts_with("http://") || raw.starts_with("https://")) {
        return None;
    }
    let base = raw.split(['?', '#']).next()?.trim_end_matches('/');
    Some(base.to_string())
}

pub(crate) struct CdnClient {
    http: reqwest::Client,
    endpoints: Vec<Endpoint>,
}

impl CdnClient {
    fn from_cdn(http: &reqwest::Client, cdn: &CdnRow) -> Result<Self, String> {
        let mut endpoints = Vec::new();
        let mut push = |origin: String| {
            let endpoint = Endpoint {
                origin,
                path: cdn.path.clone(),
                config_path: cdn.config_path.clone(),
            };
            if !endpoints.contains(&endpoint) {
                endpoints.push(endpoint);
            }
        };
        // TLS endpoints first, then HTTP fallbacks; some older hosts only
        // answer plain HTTP and some networks block TLS to one host.
        for server in cdn.servers.iter().filter(|server| server.starts_with("https://")) {
            if let Some(origin) = origin_of(server) {
                push(origin);
            }
        }
        for host in &cdn.hosts {
            push(format!("https://{host}"));
        }
        for server in cdn.servers.iter().filter(|server| server.starts_with("http://")) {
            if let Some(origin) = origin_of(server) {
                push(origin);
            }
        }
        for host in &cdn.hosts {
            push(format!("http://{host}"));
        }
        if endpoints.is_empty() {
            return Err("CDN table listed no usable hosts".into());
        }
        Ok(Self {
            http: http.clone(),
            endpoints,
        })
    }

    async fn fetch(
        &self,
        kind: &str,
        hash: &str,
        range: Option<(u64, u64)>,
    ) -> Result<Vec<u8>, String> {
        let mut last = String::new();
        for endpoint in &self.endpoints {
            let url = match kind {
                "config" => endpoint.config_url(hash),
                "product-config" => endpoint.product_config_url(hash),
                "data" => endpoint.data_url(hash),
                "index" => endpoint.index_url(hash),
                _ => Err("unknown CDN file kind".into()),
            };
            let url = match url {
                Ok(url) => url,
                Err(error) => return Err(error),
            };
            let mut request = self.http.get(&url);
            if let Some((start, end)) = range {
                request = request.header(reqwest::header::RANGE, format!("bytes={start}-{end}"));
            }
            match request.send().await {
                Ok(mut response)
                    if response.status().is_success()
                        && (range.is_none() || response.status() == reqwest::StatusCode::PARTIAL_CONTENT) =>
                {
                    // Stream the body and pay each network chunk into the shared
                    // download bucket before pulling the next one; buffering the
                    // whole response would let CDN ranges bypass the cap.
                    let mut bytes = Vec::new();
                    loop {
                        match response.chunk().await {
                            Ok(Some(chunk)) => {
                                crate::download_limit::throttle(chunk.len()).await;
                                bytes.extend_from_slice(&chunk);
                            }
                            Ok(None) => return Ok(bytes),
                            Err(error) => {
                                last = format!("{url}: {error}");
                                break;
                            }
                        }
                    }
                }
                Ok(response) => last = format!("{url}: HTTP {}", response.status()),
                Err(error) => last = format!("{url}: {error}"),
            }
        }
        Err(if last.is_empty() {
            format!("CDN request for {hash} failed")
        } else {
            last
        })
    }

    pub(crate) async fn fetch_config(&self, hash: &str) -> Result<String, String> {
        let bytes = self.fetch("config", hash, None).await?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }

    pub(crate) async fn fetch_product_config(&self, hash: &str) -> Result<String, String> {
        let bytes = self.fetch("product-config", hash, None).await?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }

    pub(crate) async fn fetch_data(&self, hash: &str) -> Result<Vec<u8>, String> {
        self.fetch("data", hash, None).await
    }

    pub(crate) async fn fetch_index(&self, hash: &str) -> Result<Vec<u8>, String> {
        self.fetch("index", hash, None).await
    }

    pub(crate) async fn fetch_range(&self, hash: &str, start: u64, end: u64) -> Result<Vec<u8>, String> {
        self.fetch("data", hash, Some((start, end))).await
    }
}

#[derive(Debug, Clone)]
pub(crate) struct KeyValue {
    map: HashMap<String, Vec<String>>,
}

impl KeyValue {
    pub(crate) fn parse(text: &str) -> Self {
        let mut map: HashMap<String, Vec<String>> = HashMap::new();
        for line in text.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let Some((key, value)) = line.split_once('=') else {
                continue;
            };
            let key = key.trim().to_string();
            let values: Vec<String> = value
                .split_whitespace()
                .map(str::trim)
                .filter(|word| !word.is_empty())
                .map(str::to_string)
                .collect();
            map.insert(key, values);
        }
        Self { map }
    }

    pub(crate) fn first(&self, key: &str) -> Option<&str> {
        self.map.get(key).and_then(|values| values.first()).map(String::as_str)
    }

    pub(crate) fn values(&self, key: &str) -> &[String] {
        self.map.get(key).map(Vec::as_slice).unwrap_or(&[])
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct KeyPair {
    pub ckey: EKey,
    pub ekey: EKey,
}

impl KeyPair {
    fn from_words(words: &[String]) -> Option<Self> {
        if words.len() < 2 {
            return None;
        }
        let ckey = hash16(&words[0])?;
        let ekey = hash16(&words[1])?;
        Some(Self { ckey, ekey })
    }
}

fn hash16(text: &str) -> Option<EKey> {
    let bytes = hex_decode(text)?;
    if bytes.len() != 16 {
        return None;
    }
    let mut key = [0u8; 16];
    key.copy_from_slice(&bytes);
    Some(key)
}

#[derive(Debug, Clone)]
pub(crate) struct BuildConfig {
    pub raw: String,
    pub kv: KeyValue,
}

impl BuildConfig {
    pub(crate) fn parse(text: &str) -> Self {
        Self {
            raw: text.to_string(),
            kv: KeyValue::parse(text),
        }
    }

    pub(crate) fn pair(&self, key: &str) -> Option<KeyPair> {
        KeyPair::from_words(self.kv.values(key))
    }

    pub(crate) fn root_ckey(&self) -> Option<EKey> {
        hash16(self.kv.first("root")?)
    }

    pub(crate) fn install_size(&self) -> Option<u64> {
        self.kv
            .values("install-size")
            .first()
            .and_then(|value| value.parse().ok())
    }

    /// Encoding keys (CDN addresses) of loose metadata named by build config:
    /// `vfs-root`, `vfs-N`, `size`, `patch` and similar pair/single entries.
    pub(crate) fn auxiliary_ekey_words(&self) -> Vec<EKey> {
        let mut out = Vec::new();
        for (key, values) in &self.kv.map {
            if matches!(
                key.as_str(),
                "encoding" | "install" | "download" | "root" | "patch" | "patch-index"
            ) {
                continue;
            }
            if key == "size" || key == "vfs-root" || key.starts_with("vfs-") {
                // A key with no value in the table is skipped, not indexed blind.
                let ekey = values
                    .get(1)
                    .or_else(|| values.first())
                    .and_then(|word| hash16(word));
                if let Some(ekey) = ekey {
                    out.push(ekey);
                }
            }
        }
        out
    }
}

#[derive(Debug, Clone)]
pub(crate) struct CdnConfig {
    pub archives: Vec<String>,
    pub file_index: Option<String>,
}

impl CdnConfig {
    pub(crate) fn parse(text: &str) -> Self {
        let kv = KeyValue::parse(text);
        let hashes = |key: &str| -> Vec<String> {
            kv.values(key)
                .iter()
                .filter(|value| validate_hash(value).is_ok())
                .map(|value| value.to_ascii_lowercase())
                .collect()
        };
        Self {
            archives: hashes("archives"),
            file_index: hashes("file-index").into_iter().next(),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub(crate) struct ProductConfig {
    pub dirname: String,
    pub required_space: u64,
    pub shared_subfolder: String,
    pub executable: String,
    /// Tags the product config asks Windows to install, e.g. `Windows code`
    /// for StarCraft II or the content packs of Hearthstone.
    pub win_tags: Vec<String>,
    pub arch_tags: Vec<String>,
}

impl ProductConfig {
    pub(crate) fn parse(json: &str) -> Result<Self, String> {
        let value: serde_json::Value =
            serde_json::from_str(json).map_err(|e| format!("product config JSON: {e}"))?;
        let text_at = |pointer: &str| -> String {
            value
                .pointer(pointer)
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string()
        };
        let number_at = |pointer: &str| -> u64 {
            value
                .pointer(pointer)
                .and_then(|v| v.as_u64())
                .unwrap_or(0)
        };
        let mut required_space = number_at("/platform/win/config/form/game_dir/required_space");
        if required_space == 0 {
            required_space = number_at("/all/config/form/game_dir/required_space");
        }
        let strings_at = |pointer: &str| -> Vec<String> {
            value
                .pointer(pointer)
                .and_then(|v| v.as_array())
                .map(|rows| {
                    rows.iter()
                        .filter_map(|row| row.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default()
        };
        let mut win_tags = strings_at("/platform/win/config/tags");
        win_tags.extend(strings_at("/platform/win/config/tags_64bit"));
        win_tags.extend(strings_at("/platform/win/config/tags_arm64"));
        let mut arch_tags = strings_at("/platform/win/config/tags_64bit");
        arch_tags.extend(strings_at("/platform/win/config/tags_arm64"));
        Ok(Self {
            dirname: text_at("/all/config/form/game_dir/dirname"),
            required_space,
            shared_subfolder: text_at("/all/config/shared_container_default_subfolder"),
            executable: text_at("/platform/win/config/binaries/game/relative_path"),
            win_tags,
            arch_tags,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bpsv_tables_parse_headers_and_rows() {
        let text = "Region!STRING:0|BuildConfig!HEX:16|CDNConfig!HEX:16|KeyRing!HEX:16|BuildId!DEC:4|VersionsName!String:0|ProductConfig!HEX:16\n## seqn = 1\nus|aa|bb|cc|12|1.2.3|dd\neu|ee|ff||13|1.2.4|11\n";
        let table = Table::parse(text).unwrap();
        assert_eq!(table.rows().len(), 2);
        assert_eq!(cell(&table.rows()[0], "Region"), "us");
        assert_eq!(cell(&table.rows()[0], "VersionsName"), "1.2.3");
        assert_eq!(cell(&table.rows()[1], "KeyRing"), "");
    }

    #[test]
    fn build_and_cdn_configs_expose_keys_and_lists() {
        let build = BuildConfig::parse(
            "# Build Configuration\nroot = 77d330503e63d0a7012e808aecc6c2b5\ninstall = 15dec1fd9cd4ca2b01ed7c6662352432 93ecdef31963512e8d98c4444b45bd99\ninstall-size = 4050 4113\nvfs-root = 70acce80e089a4f94a1baad2c7967f34 93ca84db28ad8bf7f2ff9ffac4a8a7d7\n",
        );
        let install = build.pair("install").unwrap();
        assert_eq!(hex_string(&install.ckey), "15dec1fd9cd4ca2b01ed7c6662352432");
        assert_eq!(hex_string(&install.ekey), "93ecdef31963512e8d98c4444b45bd99");
        assert_eq!(build.install_size(), Some(4050));
        assert_eq!(build.auxiliary_ekey_words().len(), 1);
        let cdn = CdnConfig::parse(
            "archives = 0017a402f556fbece46c38dc431a2c9b 0070967676f508d6c0b6d44372201635\narchive-group = 25baea255a5b759d069041486a2b3781\nfile-index = 4003b6fe6d5f9d0262697d469f77b005\n",
        );
        assert_eq!(cdn.archives.len(), 2);
        assert_eq!(cdn.file_index.as_deref(), Some("4003b6fe6d5f9d0262697d469f77b005"));
    }

    #[test]
    fn product_config_reads_folder_and_space() {
        let json = r#"{"all":{"config":{"supported_locales":["enUS","deDE"],"shared_container_default_subfolder":"_retail_","form":{"game_dir":{"dirname":"World of Warcraft"}}}},"platform":{"win":{"config":{"binaries":{"game":{"relative_path":"Wow.exe"}},"form":{"game_dir":{"required_space":52000000000}}}}}}"#;
        let product = ProductConfig::parse(json).unwrap();
        assert_eq!(product.dirname, "World of Warcraft");
        assert_eq!(product.required_space, 52_000_000_000);
        assert_eq!(product.shared_subfolder, "_retail_");
        assert_eq!(product.executable, "Wow.exe");
    }

    fn hex_string(bytes: &[u8]) -> String {
        super::super::format::hex_encode(bytes)
    }
}
