//! Loopback HTTP CONNECT relay: request parsing, DNS-over-HTTPS resolution and the SOCKS5 tunnel to ByeDPI.

/// Parses the first line of an HTTP proxy request: `CONNECT host:port HTTP/1.1`.
pub(crate) fn parse_connect_request(head: &str) -> Option<(String, u16)> {
    let line = head.lines().next()?.trim_end_matches('\r');
    let mut parts = line.split_whitespace();
    if !parts.next()?.eq_ignore_ascii_case("CONNECT") {
        return None;
    }
    let target = parts.next()?;
    let (host, port) = target.rsplit_once(':')?;
    let port: u16 = port.parse().ok()?;
    if port == 0 || host.is_empty() || host.len() > 253 {
        return None;
    }
    if host
        .bytes()
        .any(|b| !(b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_')))
    {
        return None;
    }
    Some((host.trim_end_matches('.').to_ascii_lowercase(), port))
}

/// Parsed first request line of the local HTTP proxy.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ProxyRequest {
    /// HTTPS tunnel: `CONNECT host:port HTTP/1.1`.
    Connect { host: String, port: u16 },
    /// Plain HTTP proxy request with the rewritten origin-form head.
    Http { host: String, port: u16, origin_head: String },
}

fn valid_proxy_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
}

/// Parses either a CONNECT tunnel or an absolute-form plain HTTP request.
pub(crate) fn parse_proxy_request(head: &str) -> Option<ProxyRequest> {
    let line = head.lines().next()?.trim_end_matches('\r');
    let mut parts = line.split_whitespace();
    let method = parts.next()?;
    if method.eq_ignore_ascii_case("CONNECT") {
        let (host, port) = parse_connect_request(head)?;
        return Some(ProxyRequest::Connect { host, port });
    }
    let target = parts.next()?;
    let version = parts.next()?;
    if parts.next().is_some() || !version.starts_with("HTTP/1.") {
        return None;
    }
    if !method.bytes().all(|b| b.is_ascii_alphabetic() || matches!(b, b'-' | b'_')) {
        return None;
    }
    let lower_target = target.to_ascii_lowercase();
    // Only plain HTTP may use the absolute-form proxy path; HTTPS must arrive
    // as CONNECT so this relay never writes plaintext to a TLS port.
    if !lower_target.starts_with("http://") {
        return None;
    }
    let url = url::Url::parse(target).ok()?;
    if url.scheme() != "http" {
        return None;
    }
    let host = url.host_str()?.trim_end_matches('.').to_ascii_lowercase();
    if !valid_proxy_host(&host) {
        return None;
    }
    let port = url.port_or_known_default()?;
    if port == 0 {
        return None;
    }
    let mut origin = url.path().to_string();
    if origin.is_empty() {
        origin.push('/');
    }
    if let Some(query) = url.query() {
        origin.push('?');
        origin.push_str(query);
    }
    let line_end = head.find("\r\n").unwrap_or(head.len());
    let rest = if line_end < head.len() { &head[line_end + 2..] } else { "" };
    // Forward one HTTP exchange only: strip proxy/hop-by-hop headers and close
    // the origin connection so a keep-alive follow-up cannot reach a different
    // host over the same upstream socket.
    let mut origin_head = format!("{method} {origin} {version}\r\n");
    for line in rest.split("\r\n") {
        if line.is_empty() {
            continue;
        }
        let name = line.split(':').next().unwrap_or("").trim().to_ascii_lowercase();
        if matches!(
            name.as_str(),
            "proxy-connection" | "proxy-authorization" | "connection" | "keep-alive"
        ) {
            continue;
        }
        origin_head.push_str(line);
        origin_head.push_str("\r\n");
    }
    origin_head.push_str("Connection: close\r\n\r\n");
    Some(ProxyRequest::Http { host, port, origin_head })
}

/// SOCKS5 CONNECT request for an IPv4 literal (ByeDPI then needs no DNS lookup).
pub(crate) fn socks5_connect_request(ip: std::net::Ipv4Addr, port: u16) -> [u8; 10] {
    let octets = ip.octets();
    [
        0x05,
        0x01,
        0x00,
        0x01,
        octets[0],
        octets[1],
        octets[2],
        octets[3],
        (port >> 8) as u8,
        port as u8,
    ]
}

/// IPv4 `A` records from a DNS-over-HTTPS JSON answer (Cloudflare and Google
/// share this shape: `{ "Answer": [{ "type": 1, "data": "1.2.3.4" }] }`).
pub(crate) fn parse_doh_answers(json: &str) -> Vec<std::net::Ipv4Addr> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(json) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Some(answers) = value.get("Answer").and_then(|a| a.as_array()) {
        for answer in answers {
            if answer.get("type").and_then(|t| t.as_u64()) != Some(1) {
                continue;
            }
            let Some(data) = answer.get("data").and_then(|d| d.as_str()) else {
                continue;
            };
            if let Ok(ip) = data.parse::<std::net::Ipv4Addr>() {
                if !out.contains(&ip) {
                    out.push(ip);
                }
            }
        }
    }
    out
}

/// Builds a minimal RFC 1035 / RFC 8484 wire-format `A` query for `host`.
/// Used by DoH resolvers that only speak `application/dns-message` (such as
/// AdGuard, OpenDNS and profileless NextDNS).
pub(crate) fn build_dns_a_query(host: &str) -> Option<Vec<u8>> {
    let host = host.trim().trim_end_matches('.');
    if !valid_proxy_host(host) {
        return None;
    }
    let mut packet = Vec::with_capacity(12 + host.len() + 6);
    // RFC 8484 §4.1 recommends ID 0 for HTTP cacheability; RD=1, QDCOUNT=1.
    packet.extend_from_slice(&[
        0x00, 0x00, // ID
        0x01, 0x00, // Flags: standard query, recursion desired
        0x00, 0x01, // QDCOUNT = 1
        0x00, 0x00, // ANCOUNT = 0
        0x00, 0x00, // NSCOUNT = 0
        0x00, 0x00, // ARCOUNT = 0
    ]);
    for label in host.split('.') {
        if label.is_empty() || label.len() > 63 {
            return None;
        }
        packet.push(label.len() as u8);
        packet.extend(label.bytes().map(|b| b.to_ascii_lowercase()));
    }
    packet.push(0x00); // Root label
    packet.extend_from_slice(&[0x00, 0x01, 0x00, 0x01]); // QTYPE=A, QCLASS=IN
    Some(packet)
}

fn skip_dns_name(packet: &[u8], mut offset: usize) -> Option<usize> {
    for _ in 0..128 {
        let len = *packet.get(offset)?;
        if len == 0 {
            return Some(offset + 1);
        }
        if len & 0xC0 == 0xC0 {
            // Compression pointer terminates the encoded name in this record.
            return (offset + 2 <= packet.len()).then_some(offset + 2);
        }
        if len & 0xC0 != 0 {
            return None;
        }
        offset = offset.checked_add(1 + usize::from(len))?;
        if offset > packet.len() {
            return None;
        }
    }
    None
}

/// Extracts deduplicated IPv4 `A` records from an RFC 1035 DNS wire response.
pub(crate) fn parse_dns_a_response(packet: &[u8]) -> Vec<std::net::Ipv4Addr> {
    if packet.len() < 12 {
        return Vec::new();
    }
    let is_response = (packet[2] & 0x80) != 0;
    let rcode = packet[3] & 0x0F;
    if !is_response || rcode != 0 {
        return Vec::new();
    }
    let qdcount = u16::from_be_bytes([packet[4], packet[5]]);
    let ancount = u16::from_be_bytes([packet[6], packet[7]]);
    let mut offset = 12;
    for _ in 0..qdcount {
        let Some(next) = skip_dns_name(packet, offset) else {
            return Vec::new();
        };
        let Some(after_q) = next.checked_add(4) else {
            return Vec::new();
        };
        if after_q > packet.len() {
            return Vec::new();
        }
        offset = after_q;
    }
    let mut out = Vec::new();
    for _ in 0..ancount {
        let Some(next) = skip_dns_name(packet, offset) else {
            break;
        };
        let Some(rdata_start) = next.checked_add(10) else {
            break;
        };
        if rdata_start > packet.len() {
            break;
        }
        let rtype = u16::from_be_bytes([packet[next], packet[next + 1]]);
        let rclass = u16::from_be_bytes([packet[next + 2], packet[next + 3]]);
        let rdlength = usize::from(u16::from_be_bytes([packet[next + 8], packet[next + 9]]));
        let Some(rdata_end) = rdata_start.checked_add(rdlength) else {
            break;
        };
        if rdata_end > packet.len() {
            break;
        }
        if rtype == 1 && rclass == 1 && rdlength == 4 {
            let ip = std::net::Ipv4Addr::new(
                packet[rdata_start],
                packet[rdata_start + 1],
                packet[rdata_start + 2],
                packet[rdata_start + 3],
            );
            if !out.contains(&ip) {
                out.push(ip);
            }
        }
        offset = rdata_end;
    }
    out
}

/// Returns how many peeked bytes complete the header when `peeked` is
/// appended to `head` (no delimiter is assumed to be in `head` yet).
pub(super) fn header_end_in_peek(head: &[u8], peeked: &[u8]) -> Option<usize> {
    const END: &[u8; 4] = b"\r\n\r\n";
    // Check a delimiter straddling the already-drained head and the peek
    // window first: otherwise a later delimiter inside peeked bytes (body
    // or a pipelined request) would win over the real header end at byte 1.
    let tail_len = head.len().min(3);
    if tail_len > 0 {
        let tail = &head[head.len() - tail_len..];
        let prefix_len = peeked.len().min(3);
        let mut bridge = Vec::with_capacity(tail_len + prefix_len);
        bridge.extend_from_slice(tail);
        bridge.extend_from_slice(&peeked[..prefix_len]);
        for pos in 0..bridge.len().saturating_sub(3) {
            if &bridge[pos..pos + 4] == END && pos < tail_len && pos + 4 > tail_len {
                return Some(pos + 4 - tail_len);
            }
        }
    }
    if let Some(pos) = peeked.windows(4).position(|window| window == END) {
        return Some(pos + 4);
    }
    None
}

#[cfg(windows)]
mod imp {
    use super::*;
    use super::super::is_proxied_host;
    use std::collections::HashMap;
    use std::io;
    use std::net::{Ipv4Addr, SocketAddr};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};
    use tokio::time::timeout;

    const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
    const HEAD_LIMIT: usize = 8192;
    const DOH_TIMEOUT: Duration = Duration::from_secs(3);
    const DOH_RESPONSE_LIMIT: usize = 64 * 1024;
    const DNS_TTL: Duration = Duration::from_secs(600);
    /// A plain-DNS fallback can carry a poisoned ISP answer, so never pin it
    /// for the full DoH cache lifetime.
    const FALLBACK_DNS_TTL: Duration = Duration::from_secs(15);

    #[derive(Clone, Copy)]
    enum DohKind {
        Json,
        Wire,
    }

    /// DoH endpoints tried in order; IP literals come first so a poisoned system
    /// resolver cannot break the lookup itself. The last working endpoint index
    /// is remembered so subsequent Discord subdomains skip blocked providers.
    const DOH_ENDPOINTS: &[(&str, DohKind)] = &[
        ("https://1.1.1.1/dns-query", DohKind::Json),
        ("https://8.8.8.8/resolve", DohKind::Json),
        ("https://cloudflare-dns.com/dns-query", DohKind::Json),
        ("https://dns.google/resolve", DohKind::Json),
        ("https://unfiltered.adguard-dns.com/dns-query", DohKind::Wire),
        ("https://doh.opendns.com/dns-query", DohKind::Wire),
        // Profileless RFC 8484 fallback: stays reachable on strict ISPs (such as
        // Vodafone TR) where Cloudflare, Google and AdGuard DoH are blocked.
        ("https://dns.nextdns.io/", DohKind::Wire),
    ];

    static PREFERRED_DOH: AtomicUsize = AtomicUsize::new(0);

    #[derive(Clone)]
    struct DnsCacheEntry {
        ips: Vec<Ipv4Addr>,
        expires_at: Instant,
    }

    type DnsCache = HashMap<String, DnsCacheEntry>;
    type DnsResult = Result<Vec<Ipv4Addr>, String>;
    type DnsBroadcast = tokio::sync::broadcast::Sender<DnsResult>;

    fn dns_cache() -> &'static Mutex<DnsCache> {
        static CACHE: OnceLock<Mutex<DnsCache>> = OnceLock::new();
        CACHE.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn dns_inflight() -> &'static Mutex<HashMap<String, DnsBroadcast>> {
        static INFLIGHT: OnceLock<Mutex<HashMap<String, DnsBroadcast>>> = OnceLock::new();
        INFLIGHT.get_or_init(|| Mutex::new(HashMap::new()))
    }

    /// Removes the in-flight entry when the leader request is cancelled.
    struct InflightGuard<'a> {
        host: &'a str,
        armed: bool,
    }

    impl Drop for InflightGuard<'_> {
        fn drop(&mut self) {
            if self.armed {
                if let Ok(mut map) = dns_inflight().lock() {
                    map.remove(self.host);
                }
            }
        }
    }

    pub(crate) async fn serve_relay(listener: TcpListener, byedpi_port: u16) {
        let client = match reqwest::Client::builder()
            .no_proxy()
            .timeout(DOH_TIMEOUT)
            .build()
        {
            Ok(client) => client,
            Err(error) => {
                crate::perf::write_line_global(&format!(
                    "discord-access: DoH client failed: {error}"
                ));
                return;
            }
        };
        loop {
            match listener.accept().await {
                Ok((stream, _)) => {
                    let client = client.clone();
                    tokio::spawn(async move {
                        handle_relay_conn(stream, byedpi_port, client).await;
                    });
                }
                Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
            }
        }
    }

    async fn handle_relay_conn(
        mut client_stream: TcpStream,
        byedpi_port: u16,
        http: reqwest::Client,
    ) {
        let Some(head) = read_http_head(&mut client_stream).await else {
            let _ = write_proxy_error(&mut client_stream, "400 Bad Request").await;
            return;
        };
        let Some(request) = parse_proxy_request(&head) else {
            let _ = write_proxy_error(&mut client_stream, "405 Method Not Allowed").await;
            return;
        };
        let (host, port, origin_head) = match &request {
            ProxyRequest::Connect { host, port } => (host.as_str(), *port, None),
            ProxyRequest::Http { host, port, origin_head } => {
                (host.as_str(), *port, Some(origin_head.as_str()))
            }
        };
        // The relay only dials Discord hostnames, so a process that finds the
        // loopback port cannot use it as a general-purpose proxy.
        if !is_proxied_host(host) {
            let _ = write_proxy_error(&mut client_stream, "403 Forbidden").await;
            return;
        }
        let ips = match resolve_ipv4s(&http, host).await {
            Ok(ips) => ips,
            Err(error) => {
                crate::perf::write_line_global(&format!("discord-access: {error}"));
                let _ = write_proxy_error(&mut client_stream, "502 Bad Gateway").await;
                return;
            }
        };
        let mut upstream = None;
        let mut last_error = String::new();
        for ip in ips {
            match connect_via_byedpi(byedpi_port, ip, port).await {
                Ok(stream) => {
                    upstream = Some(stream);
                    break;
                }
                Err(error) => last_error = format!("{ip}: {error}"),
            }
        }
        let Some(mut upstream) = upstream else {
            crate::perf::write_line_global(&format!(
                "discord-access: {host}:{port} via {last_error}"
            ));
            let _ = write_proxy_error(&mut client_stream, "502 Bad Gateway").await;
            return;
        };
        if let Some(origin_head) = origin_head {
            // Plain HTTP goes straight to the origin in origin-form; the
            // response streams back through the same tunnel path below.
            if upstream.write_all(origin_head.as_bytes()).await.is_err() {
                return;
            }
        } else {
            if client_stream
                .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .await
                .is_err()
            {
                return;
            }
        }
        let _ = tokio::io::copy_bidirectional(&mut client_stream, &mut upstream).await;
    }

    async fn write_proxy_error(stream: &mut TcpStream, status: &str) -> io::Result<()> {
        let response = format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        stream.write_all(response.as_bytes()).await?;
        let _ = stream.shutdown().await;
        Ok(())
    }

    /// Reads an HTTP request head with `peek` so no early tunnel bytes are
    /// consumed. Complete chunks are drained at once while any trailing bytes
    /// stay in the socket for the tunnel or forwarded request.
    pub(crate) async fn read_http_head(stream: &mut TcpStream) -> Option<String> {
        let mut head: Vec<u8> = Vec::with_capacity(512);
        let mut peek = vec![0u8; HEAD_LIMIT];
        let deadline = tokio::time::Instant::now() + CONNECT_TIMEOUT;
        loop {
            let left = deadline.saturating_duration_since(tokio::time::Instant::now());
            if left.is_zero() {
                return None;
            }
            let n = match timeout(left, stream.peek(&mut peek)).await {
                Ok(Ok(n)) if n > 0 => n,
                _ => return None,
            };
            let window = &peek[..n];
            if let Some(need) = header_end_in_peek(&head, window) {
                if head.len() + need > HEAD_LIMIT {
                    return None;
                }
                let mut ending = vec![0u8; need];
                let left = deadline.saturating_duration_since(tokio::time::Instant::now());
                if left.is_zero() {
                    return None;
                }
                match timeout(left, stream.read_exact(&mut ending)).await {
                    Ok(Ok(_)) => {
                        head.extend_from_slice(&ending);
                        return String::from_utf8(head).ok();
                    }
                    _ => return None,
                }
            }
            if head.len() + n > HEAD_LIMIT {
                return None;
            }
            // No delimiter yet: every peeked byte is still part of the head.
            let mut chunk = vec![0u8; n];
            let left = deadline.saturating_duration_since(tokio::time::Instant::now());
            if left.is_zero() {
                return None;
            }
            match timeout(left, stream.read_exact(&mut chunk)).await {
                Ok(Ok(_)) => head.extend_from_slice(&chunk),
                _ => return None,
            }
        }
    }

    /// Runs the SOCKS5 handshake against ByeDPI for an already resolved IPv4
    /// address (ByeDPI's SOCKS5 server would otherwise resolve the hostname
    /// through the possibly poisoned system resolver).
    pub(crate) async fn connect_via_byedpi(
        byedpi_port: u16,
        ip: Ipv4Addr,
        port: u16,
    ) -> Result<TcpStream, String> {
        let mut stream = timeout(
            CONNECT_TIMEOUT,
            TcpStream::connect(("127.0.0.1", byedpi_port)),
        )
        .await
        .map_err(|_| "ByeDPI connect timeout".to_string())?
        .map_err(|error| format!("ByeDPI connect: {error}"))?;
        timeout(CONNECT_TIMEOUT, async {
            stream.write_all(&[0x05, 0x01, 0x00]).await?;
            let mut greeting = [0u8; 2];
            stream.read_exact(&mut greeting).await?;
            if greeting != [0x05, 0x00] {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "SOCKS5 greeting rejected",
                ));
            }
            stream
                .write_all(&socks5_connect_request(ip, port))
                .await?;
            let mut reply = [0u8; 4];
            stream.read_exact(&mut reply).await?;
            if reply[0] != 0x05 || reply[1] != 0x00 {
                return Err(io::Error::new(
                    io::ErrorKind::ConnectionRefused,
                    format!("SOCKS5 connect failed ({})", reply[1]),
                ));
            }
            let skip = match reply[3] {
                0x01 => 4 + 2,
                0x03 => {
                    let mut len = [0u8; 1];
                    stream.read_exact(&mut len).await?;
                    usize::from(len[0]) + 2
                }
                0x04 => 16 + 2,
                _ => {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        "SOCKS5 bad address type",
                    ))
                }
            };
            let mut discard = vec![0u8; skip];
            stream.read_exact(&mut discard).await?;
            Ok::<(), io::Error>(())
        })
        .await
        .map_err(|_| "ByeDPI handshake timeout".to_string())?
        .map_err(|error| format!("ByeDPI handshake: {error}"))?;
        Ok(stream)
    }

    /// Resolves through DNS-over-HTTPS and keeps every IPv4 answer so the relay
    /// can fall back across edge IPs. Concurrent connections for one host share
    /// a single lookup (singleflight), so a cold Discord page does not fan out
    /// 15–20 parallel DoH requests. Falls back to the system resolver only when
    /// every DoH endpoint is unreachable, and caches that answer briefly so a
    /// poisoned plain-DNS reply cannot stick around.
    pub(crate) async fn resolve_ipv4s(http: &reqwest::Client, host: &str) -> Result<Vec<Ipv4Addr>, String> {
        if let Some(ips) = cached_ips(host) {
            return Ok(ips);
        }
        let follower = {
            let Ok(mut map) = dns_inflight().lock() else {
                return resolve_ipv4s_uncached(http, host).await;
            };
            if let Some(tx) = map.get(host) {
                Some(tx.subscribe())
            } else {
                let (tx, _) = tokio::sync::broadcast::channel(1);
                map.insert(host.to_string(), tx);
                None
            }
        };
        if let Some(mut follower) = follower {
            return match follower.recv().await {
                Ok(result) => result,
                // The leader was cancelled before answering; take over.
                Err(_) => resolve_ipv4s_uncached(http, host).await,
            };
        }
        let mut guard = InflightGuard { host, armed: true };
        let result = resolve_ipv4s_uncached(http, host).await;
        if let Ok(mut map) = dns_inflight().lock() {
            if let Some(tx) = map.remove(host) {
                guard.armed = false;
                let _ = tx.send(result.clone());
            }
        }
        result
    }

    async fn read_capped_body(mut response: reqwest::Response, limit: usize) -> Option<Vec<u8>> {
        if response
            .content_length()
            .is_some_and(|length| length as usize > limit)
        {
            return None;
        }
        let mut out = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            if out.len() + chunk.len() > limit {
                return None;
            }
            out.extend_from_slice(&chunk);
        }
        Some(out)
    }

    async fn query_doh_endpoint(
        http: &reqwest::Client,
        endpoint: &str,
        kind: DohKind,
        host: &str,
        wire_query: Option<&[u8]>,
    ) -> Option<Vec<Ipv4Addr>> {
        match kind {
            DohKind::Json => {
                let response = http
                    .get(endpoint)
                    .query(&[("name", host), ("type", "A")])
                    .header("accept", "application/dns-json")
                    .send()
                    .await
                    .ok()?;
                if !response.status().is_success() {
                    return None;
                }
                let bytes = read_capped_body(response, DOH_RESPONSE_LIMIT).await?;
                let body = String::from_utf8(bytes).ok()?;
                let ips = parse_doh_answers(&body);
                if ips.is_empty() { None } else { Some(ips) }
            }
            DohKind::Wire => {
                let query = wire_query?;
                let response = http
                    .post(endpoint)
                    .header("content-type", "application/dns-message")
                    .header("accept", "application/dns-message")
                    .body(query.to_vec())
                    .send()
                    .await
                    .ok()?;
                if !response.status().is_success() {
                    return None;
                }
                let bytes = read_capped_body(response, DOH_RESPONSE_LIMIT).await?;
                let ips = parse_dns_a_response(&bytes);
                if ips.is_empty() { None } else { Some(ips) }
            }
        }
    }

    async fn resolve_ipv4s_uncached(
        http: &reqwest::Client,
        host: &str,
    ) -> Result<Vec<Ipv4Addr>, String> {
        let wire_query = build_dns_a_query(host);
        let count = DOH_ENDPOINTS.len();
        let start = PREFERRED_DOH.load(Ordering::Relaxed) % count;
        for step in 0..count {
            let idx = (start + step) % count;
            let (endpoint, kind) = DOH_ENDPOINTS[idx];
            if let Some(ips) = query_doh_endpoint(http, endpoint, kind, host, wire_query.as_deref()).await {
                PREFERRED_DOH.store(idx, Ordering::Relaxed);
                remember_ips(host, &ips, DNS_TTL);
                return Ok(ips);
            }
        }
        if let Ok(addrs) = tokio::net::lookup_host((host, 443u16)).await {
            let ips: Vec<Ipv4Addr> = addrs
                .filter_map(|addr| match addr {
                    SocketAddr::V4(v4) => Some(*v4.ip()),
                    SocketAddr::V6(_) => None,
                })
                .collect();
            if !ips.is_empty() {
                remember_ips(host, &ips, FALLBACK_DNS_TTL);
                return Ok(ips);
            }
        }
        Err(format!("could not resolve {host}"))
    }

    fn cached_ips(host: &str) -> Option<Vec<Ipv4Addr>> {
        let cache = dns_cache().lock().ok()?;
        let entry = cache.get(host)?;
        if Instant::now() >= entry.expires_at {
            return None;
        }
        Some(entry.ips.clone())
    }

    fn remember_ips(host: &str, ips: &[Ipv4Addr], ttl: Duration) {
        if let Ok(mut cache) = dns_cache().lock() {
            if cache.len() > 128 {
                cache.clear();
            }
            cache.insert(
                host.to_string(),
                DnsCacheEntry {
                    ips: ips.to_vec(),
                    expires_at: Instant::now() + ttl,
                },
            );
        }
    }
}

#[cfg(windows)]
pub(super) use imp::{connect_via_byedpi, read_http_head, resolve_ipv4s, serve_relay};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connect_request_parser_accepts_connect_host_port_only() {
        assert_eq!(
            parse_connect_request("CONNECT Gateway.Discord.gg:443 HTTP/1.1\r\nHost: x\r\n\r\n"),
            Some(("gateway.discord.gg".to_string(), 443))
        );
        assert_eq!(parse_connect_request("GET / HTTP/1.1\r\n\r\n"), None);
        assert_eq!(parse_connect_request("CONNECT discord.com HTTP/1.1\r\n\r\n"), None);
        assert_eq!(parse_connect_request("CONNECT discord.com:0 HTTP/1.1\r\n\r\n"), None);
        assert_eq!(parse_connect_request("CONNECT bad/host:443 HTTP/1.1\r\n\r\n"), None);
        assert_eq!(parse_connect_request(""), None);
    }

    #[test]
    fn proxy_request_parser_accepts_plain_http_and_rewrites_origin_form() {
        let head = "GET http://Discord.gg/invite/abc?x=1 HTTP/1.1\r\nHost: discord.gg\r\nProxy-Connection: keep-alive\r\nProxy-Authorization: Basic abc\r\nConnection: keep-alive\r\nUser-Agent: test\r\n\r\n";
        let parsed = parse_proxy_request(head).expect("absolute-form GET");
        match parsed {
            ProxyRequest::Http { host, port, origin_head } => {
                assert_eq!(host, "discord.gg");
                assert_eq!(port, 80);
                assert_eq!(
                    origin_head,
                    "GET /invite/abc?x=1 HTTP/1.1\r\nHost: discord.gg\r\nUser-Agent: test\r\nConnection: close\r\n\r\n"
                );
            }
            other => panic!("expected Http request, got {other:?}"),
        }
        assert_eq!(
            parse_proxy_request("CONNECT gateway.discord.gg:443 HTTP/1.1\r\n\r\n"),
            Some(ProxyRequest::Connect { host: "gateway.discord.gg".to_string(), port: 443 })
        );
        // Absolute-form HTTPS would bypass CONNECT and leak plaintext to a TLS
        // port, so it must be rejected; clients have to use CONNECT for HTTPS.
        assert_eq!(
            parse_proxy_request("POST https://discord.com/api/v9 HTTP/1.1\r\nHost: discord.com\r\n\r\n"),
            None
        );
        // Plain origin-form requests, non-absolute targets and malformed hosts are rejected.
        assert_eq!(parse_proxy_request("GET /invite/abc HTTP/1.1\r\nHost: discord.gg\r\n\r\n"), None);
        assert_eq!(parse_proxy_request("GET ftp://discord.gg/x HTTP/1.1\r\n\r\n"), None);
        assert_eq!(parse_proxy_request("GET http://discord.gg/path HTTP/1.1\r\n\r\n").is_some(), true);
        assert_eq!(parse_proxy_request("GET http://[::1]/ HTTP/1.1\r\n\r\n"), None);
        assert_eq!(parse_proxy_request(""), None);
    }

    #[test]
    fn socks5_connect_request_encodes_ipv4_and_port() {
        let ip = std::net::Ipv4Addr::new(162, 159, 136, 232);
        assert_eq!(
            socks5_connect_request(ip, 443),
            [0x05, 0x01, 0x00, 0x01, 162, 159, 136, 232, 0x01, 0xBB]
        );
    }

    #[test]
    fn doh_answers_keep_only_ipv4_a_records() {
        let json = r#"{
            "Status": 312,
            "Answer": [
                {"name": "discord.com.", "type": 5, "data": "edge.discord.com."},
                {"name": "discord.com.", "type": 1, "data": "162.159.136.232"},
                {"name": "discord.com.", "type": 1, "data": "162.159.136.232"},
                {"name": "discord.com.", "type": 1, "data": "162.159.135.232"},
                {"name": "discord.com.", "type": 28, "data": "2606:4700::1"}
            ]
        }"#;
        let ips = parse_doh_answers(json);
        assert_eq!(
            ips,
            vec![
                std::net::Ipv4Addr::new(162, 159, 136, 232),
                std::net::Ipv4Addr::new(162, 159, 135, 232)
            ]
        );
        assert!(parse_doh_answers("not json").is_empty());
        assert!(parse_doh_answers(r#"{"Status": 3}"#).is_empty());
    }

    #[test]
    fn header_end_detects_delimiters_inside_and_across_peek_boundaries() {
        let head = b"GET / HTTP/1.1\r\nHost: discord.gg\r";
        let peeked = b"\n\r\nbody";
        assert_eq!(header_end_in_peek(head, peeked), Some(3));
        let entire = b"GET / HTTP/1.1\r\nHost: discord.gg\r\n\r\nbody";
        assert_eq!(header_end_in_peek(&[], entire), Some(36));
        assert_eq!(header_end_in_peek(b"GET / HTTP/1.1\r\nHost: dis", b"cord.gg\r\n\r\n"), Some(11));
        // Header delimiter at byte 1 of the peek wins over a later one in the body.
        assert_eq!(
            header_end_in_peek(b"GET / HTTP/1.1\r\nHost: discord.gg\r\n\r", b"\nbody\r\n\r\n"),
            Some(1)
        );
        assert_eq!(header_end_in_peek(b"GET / HTTP/1.1\r\n", b"Host: disco"), None);
    }

    #[test]
    fn dns_wire_query_and_response_roundtrip_extracts_ipv4_records() {
        let query = build_dns_a_query("Discord.COM.").expect("valid wire query");
        assert_eq!(&query[..12], &[0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
        assert_eq!(
            &query[12..],
            &[7, b'd', b'i', b's', b'c', b'o', b'r', b'd', 3, b'c', b'o', b'm', 0, 0, 1, 0, 1]
        );
        assert!(build_dns_a_query("").is_none());
        assert!(build_dns_a_query("bad/host").is_none());
        assert!(build_dns_a_query("a..b").is_none());

        // Construct an RFC 1035 response containing:
        // 1) Question for discord.com
        // 2) CNAME answer using a compression pointer to offset 12
        // 3) First A record: 162.159.136.232
        // 4) Duplicate A record: 162.159.136.232 (must be deduplicated)
        // 5) AAAA record (type 28, must be skipped)
        // 6) Second A record: 162.159.135.232
        let mut resp = vec![
            0x00, 0x00, // ID
            0x81, 0x80, // QR=1, RD=1, RA=1, RCODE=0
            0x00, 0x01, // QDCOUNT=1
            0x00, 0x05, // ANCOUNT=5
            0x00, 0x00, 0x00, 0x00,
        ];
        resp.extend_from_slice(&query[12..]);
        // CNAME -> edge.discord.com
        resp.extend_from_slice(&[
            0xC0, 0x0C, 0x00, 0x05, 0x00, 0x01, 0x00, 0x00, 0x00, 0x3C, 0x00, 0x07,
            4, b'e', b'd', b'g', b'e', 0xC0, 0x0C,
        ]);
        // A 162.159.136.232
        resp.extend_from_slice(&[
            0xC0, 0x0C, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x3C, 0x00, 0x04,
            162, 159, 136, 232,
        ]);
        // Duplicate A 162.159.136.232
        resp.extend_from_slice(&[
            0xC0, 0x0C, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x3C, 0x00, 0x04,
            162, 159, 136, 232,
        ]);
        // AAAA (type 28, 16 bytes)
        resp.extend_from_slice(&[
            0xC0, 0x0C, 0x00, 0x1C, 0x00, 0x01, 0x00, 0x00, 0x00, 0x3C, 0x00, 0x10,
            0x26, 0x06, 0x47, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1,
        ]);
        // A 162.159.135.232
        resp.extend_from_slice(&[
            0xC0, 0x0C, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x3C, 0x00, 0x04,
            162, 159, 135, 232,
        ]);
        assert_eq!(
            parse_dns_a_response(&resp),
            vec![
                std::net::Ipv4Addr::new(162, 159, 136, 232),
                std::net::Ipv4Addr::new(162, 159, 135, 232),
            ]
        );
        // Non-zero RCODE (NXDOMAIN) and truncated/query packets yield empty lists.
        let mut nxdomain = resp.clone();
        nxdomain[3] = 0x83;
        assert!(parse_dns_a_response(&nxdomain).is_empty());
        assert!(parse_dns_a_response(&query).is_empty());
        assert!(parse_dns_a_response(&resp[..10]).is_empty());
    }

}
