//! Blizzard's TACT/NGDP formats used by the direct Battle.net installer.
//!
//! Everything here is pure parsing/decoding so the tests can pin the binary
//! layouts without touching the network or disk: Jenkins hashes, BLTE
//! containers, the encoding table, CDN archive/file indices and the install
//! and download manifests with their tag bitmaps.

use std::collections::HashMap;
use std::io::Read;

use flate2::read::ZlibDecoder;

pub(crate) type EKey = [u8; 16];
pub(crate) type CKey = [u8; 16];

pub(crate) fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

pub(crate) fn hex_decode(text: &str) -> Option<Vec<u8>> {
    let text = text.trim();
    if text.len() % 2 != 0 || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut out = Vec::with_capacity(text.len() / 2);
    let bytes = text.as_bytes();
    for pair in bytes.chunks_exact(2) {
        let hi = (pair[0] as char).to_digit(16)?;
        let lo = (pair[1] as char).to_digit(16)?;
        out.push(((hi << 4) | lo) as u8);
    }
    Some(out)
}

pub(crate) fn md5_bytes(bytes: &[u8]) -> [u8; 16] {
    use md5::{Digest, Md5};
    let digest = Md5::digest(bytes);
    let mut out = [0u8; 16];
    out.copy_from_slice(&digest);
    out
}

/* ---------- Jenkins lookup3 ---------- */

fn rot(x: u32, k: u32) -> u32 {
    x.rotate_left(k)
}

fn mix(a: &mut u32, b: &mut u32, c: &mut u32) {
    *a = a.wrapping_sub(*c);
    *a ^= rot(*c, 4);
    *c = c.wrapping_add(*b);
    *b = b.wrapping_sub(*a);
    *b ^= rot(*a, 6);
    *a = a.wrapping_add(*c);
    *c = c.wrapping_sub(*b);
    *c ^= rot(*b, 8);
    *b = b.wrapping_add(*a);
    *a = a.wrapping_sub(*c);
    *a ^= rot(*c, 16);
    *c = c.wrapping_add(*b);
    *b = b.wrapping_sub(*a);
    *b ^= rot(*a, 19);
    *a = a.wrapping_add(*c);
    *c = c.wrapping_sub(*b);
    *c ^= rot(*b, 4);
    *b = b.wrapping_add(*a);
}

fn final_mix(a: &mut u32, b: &mut u32, c: &mut u32) {
    *c ^= *b;
    *c = c.wrapping_sub(rot(*b, 14));
    *a ^= *c;
    *a = a.wrapping_sub(rot(*c, 11));
    *b ^= *a;
    *b = b.wrapping_sub(rot(*a, 25));
    *c ^= *b;
    *c = c.wrapping_sub(rot(*b, 16));
    *a ^= *c;
    *a = a.wrapping_sub(rot(*c, 4));
    *b ^= *a;
    *b = b.wrapping_sub(rot(*a, 14));
    *c ^= *b;
    *c = c.wrapping_sub(rot(*b, 24));
}

pub(crate) fn hashlittle2(data: &[u8], pc: u32, pb: u32) -> (u32, u32) {
    let len = data.len();
    let mut a = 0xdead_beefu32.wrapping_add(len as u32).wrapping_add(pc);
    let mut b = a;
    let mut c = a.wrapping_add(pb);
    let mut at = 0usize;
    let mut left = len;
    while left > 12 {
        a = a.wrapping_add(u32::from_le_bytes(data[at..at + 4].try_into().unwrap()));
        b = b.wrapping_add(u32::from_le_bytes(data[at + 4..at + 8].try_into().unwrap()));
        c = c.wrapping_add(u32::from_le_bytes(data[at + 8..at + 12].try_into().unwrap()));
        mix(&mut a, &mut b, &mut c);
        at += 12;
        left -= 12;
    }
    if left == 0 {
        return (c, b);
    }
    let mut tail = [0u8; 12];
    tail[..left].copy_from_slice(&data[at..at + left]);
    a = a.wrapping_add(u32::from_le_bytes(tail[0..4].try_into().unwrap()));
    if left > 4 {
        b = b.wrapping_add(u32::from_le_bytes(tail[4..8].try_into().unwrap()));
    }
    if left > 8 {
        c = c.wrapping_add(u32::from_le_bytes(tail[8..12].try_into().unwrap()));
    }
    final_mix(&mut a, &mut b, &mut c);
    (c, b)
}

pub(crate) fn hashlittle(data: &[u8], initval: u32) -> u32 {
    hashlittle2(data, initval, 0).0
}

/* ---------- BLTE ---------- */

/// Keys from a `key-<hex> = <hex>` keyring file, named by the little-endian
/// 64-bit value Blizzard's encrypted BLTE chunks carry.
pub(crate) fn parse_keyring(text: &str) -> HashMap<u64, [u8; 16]> {
    let mut keys = HashMap::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((name, value)) = line.split_once('=') else {
            continue;
        };
        let name = name.trim().strip_prefix("key-").unwrap_or(name.trim());
        let Some(name_bytes) = hex_decode(name) else {
            continue;
        };
        if name_bytes.len() != 8 {
            continue;
        }
        let Some(value_bytes) = hex_decode(value.trim()) else {
            continue;
        };
        if value_bytes.len() != 16 {
            continue;
        }
        let key_name = u64::from_le_bytes(name_bytes.try_into().unwrap());
        let mut key = [0u8; 16];
        key.copy_from_slice(&value_bytes);
        keys.insert(key_name, key);
    }
    keys
}

fn be32(bytes: &[u8]) -> Option<u32> {
    Some(u32::from_be_bytes(bytes.get(..4)?.try_into().ok()?))
}

fn u24(bytes: &[u8]) -> usize {
    (usize::from(bytes[0]) << 16) | (usize::from(bytes[1]) << 8) | usize::from(bytes[2])
}

const MAX_DECODED: usize = 1 << 30;

pub(crate) fn blte_decode(encoded: &[u8], keys: &HashMap<u64, [u8; 16]>) -> Result<Vec<u8>, String> {
    let header_size = be32(encoded.get(4..8).ok_or("BLTE truncated")?).ok_or("BLTE truncated")? as usize;
    if header_size == 0 {
        let mut out = Vec::new();
        decode_chunk(encoded.get(8..).ok_or("BLTE truncated")?, keys, &mut out)?;
        return Ok(out);
    }
    if header_size < 12 || header_size > encoded.len() {
        return Err("BLTE header size is invalid".into());
    }
    let flags = encoded[8];
    let stride = match flags {
        0x0f => 24usize,
        0x10 => 40usize,
        other => return Err(format!("BLTE chunk table flags {other:#04x} are not supported")),
    };
    let count = u24(&encoded[9..12]);
    if count == 0 || 12 + count * stride != header_size {
        return Err("BLTE chunk table is malformed".into());
    }
    let mut out = Vec::new();
    let mut at = header_size;
    for index in 0..count {
        let row = &encoded[12 + index * stride..12 + (index + 1) * stride];
        let compressed = be32(&row[..4]).unwrap_or(0) as usize;
        let decompressed = be32(&row[4..8]).unwrap_or(0);
        if decompressed as usize > MAX_DECODED || compressed == 0 {
            return Err("BLTE chunk size is invalid".into());
        }
        let chunk = encoded
            .get(at..at.checked_add(compressed).ok_or("BLTE chunk overflow")?)
            .ok_or("BLTE chunk is truncated")?;
        at += compressed;
        let before = out.len();
        decode_chunk(chunk, keys, &mut out)?;
        let made = out.len() - before;
        // Some CDNs pad the declared size for plain chunks; trust the chunk's
        // own length but reject short reads.
        if made < decompressed as usize {
            return Err(format!(
                "BLTE chunk {index} decoded to {made} bytes, expected {decompressed}"
            ));
        }
    }
    Ok(out)
}

fn decode_chunk(
    chunk: &[u8],
    keys: &HashMap<u64, [u8; 16]>,
    out: &mut Vec<u8>,
) -> Result<(), String> {
    let Some((&mode, body)) = chunk.split_first() else {
        return Err("empty BLTE chunk".into());
    };
    match mode {
        b'N' => {
            if out.len() + body.len() > MAX_DECODED {
                return Err("BLTE output is too large".into());
            }
            out.extend_from_slice(body);
            Ok(())
        }
        b'Z' => {
            let remaining = MAX_DECODED.saturating_sub(out.len());
            let mut decoder = ZlibDecoder::new(body).take((remaining as u64).saturating_add(1));
            let mut decoded = Vec::new();
            decoder
                .read_to_end(&mut decoded)
                .map_err(|e| format!("BLTE zlib chunk failed: {e}"))?;
            if decoded.len() > remaining {
                return Err("BLTE output is too large".into());
            }
            out.extend_from_slice(&decoded);
            Ok(())
        }
        b'F' => {
            let nested = blte_decode(body, keys)?;
            if out.len().saturating_add(nested.len()) > MAX_DECODED {
                return Err("BLTE output is too large".into());
            }
            out.extend_from_slice(&nested);
            Ok(())
        }
        b'E' => {
            let Some(&name_len) = body.first() else {
                return Err("BLTE encrypted chunk is truncated".into());
            };
            let name_len = usize::from(name_len);
            if name_len == 0 || name_len > 8 || body.len() < 1 + name_len + 1 {
                return Err("BLTE encrypted chunk key header is invalid".into());
            }
            let mut name_bytes = [0u8; 8];
            name_bytes[..name_len.min(8)].copy_from_slice(&body[1..1 + name_len.min(8)]);
            let key_name = u64::from_le_bytes(name_bytes);
            let _key = keys.get(&key_name).ok_or_else(|| {
                format!(
                    "BLTE encrypted chunk needs TACT key {key_name:016x} which is not in the keyring"
                )
            })?;
            Err(format!(
                "BLTE encrypted chunks are not supported yet (key {key_name:016x})"
            ))
        }
        other => Err(format!("BLTE chunk mode {:?} is not supported", other as char)),
    }
}

/* ---------- Encoding table ---------- */

#[derive(Debug, Clone)]
pub(crate) struct Encoded {
    pub ckey: CKey,
    pub ekey: EKey,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct Encoding {
    entries: Vec<Encoded>,
}

impl Encoding {
    pub(crate) fn parse(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() < 22 || &bytes[..2] != b"EN" {
            return Err("encoding table has no EN header".into());
        }
        if bytes[3] != 16 || bytes[4] != 16 {
            return Err("encoding table uses non-MD5 keys".into());
        }
        let page_size = u16::from_be_bytes(bytes[5..7].try_into().unwrap()) as usize * 1024;
        let ckey_pages = u32::from_be_bytes(bytes[9..13].try_into().unwrap()) as usize;
        let espec = u32::from_be_bytes(bytes[18..22].try_into().unwrap()) as usize;
        let table = 22 + espec;
        let pages_start = table + ckey_pages * 32;
        let pages_end = pages_start + ckey_pages * page_size;
        if page_size == 0 || pages_end > bytes.len() {
            return Err("encoding table is truncated".into());
        }
        let mut entries = Vec::new();
        for page in 0..ckey_pages {
            let start = pages_start + page * page_size;
            let page = &bytes[start..start + page_size];
            let mut at = 0usize;
            while at + 38 <= page.len() {
                let key_count = page[at] as usize;
                if key_count == 0 {
                    break;
                }
                let entry_len = 6 + 16 + key_count * 16;
                if at + entry_len > page.len() {
                    return Err("encoding entry overruns its page".into());
                }
                let mut ckey = [0u8; 16];
                ckey.copy_from_slice(&page[at + 6..at + 22]);
                let mut ekey = [0u8; 16];
                ekey.copy_from_slice(&page[at + 22..at + 38]);
                entries.push(Encoded { ckey, ekey });
                at += entry_len;
            }
        }
        if entries.is_empty() {
            return Err("encoding table is empty".into());
        }
        if !entries.windows(2).all(|w| w[0].ckey <= w[1].ckey) {
            entries.sort_unstable_by_key(|e| e.ckey);
        }
        Ok(Self { entries })
    }

    pub(crate) fn ekey_for(&self, ckey: &CKey) -> Option<EKey> {
        let index = self.entries.binary_search_by(|e| e.ckey.cmp(ckey)).ok()?;
        Some(self.entries[index].ekey)
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.entries.len()
    }
}

/* ---------- CDN archive and file indices ---------- */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ArchiveEntry {
    pub ekey: EKey,
    pub size: u32,
    pub offset: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct LooseEntry {
    pub ekey: EKey,
    pub size: u32,
}

#[derive(Debug, Clone, Copy)]
struct IndexFooter {
    offset_bytes: usize,
    size_bytes: usize,
    key_bytes: usize,
    page_size: usize,
    count: usize,
}

fn index_footer(bytes: &[u8]) -> Result<IndexFooter, String> {
    if bytes.len() < 28 {
        return Err("archive index is too short".into());
    }
    let footer = &bytes[bytes.len() - 28..];
    let offset_bytes = footer[12] as usize;
    let size_bytes = footer[13] as usize;
    let key_bytes = footer[14] as usize;
    let hash_bytes = footer[15] as usize;
    let page_size = (footer[11] as usize) << 10;
    let count = u32::from_le_bytes(footer[16..20].try_into().unwrap()) as usize;
    if key_bytes == 0 || key_bytes > 16 || size_bytes == 0 || offset_bytes > 8 || page_size == 0 {
        return Err("archive index footer has invalid field widths".into());
    }
    let stored = &footer[20..28];
    if hash_bytes > 0 && hash_bytes <= 8 {
        // The footer checksum covers the 12 metadata bytes at 8..20 followed
        // by eight zero bytes, not the stored checksum field itself.
        let mut check = [0u8; 20];
        check[..12].copy_from_slice(&footer[8..20]);
        if stored[..hash_bytes] != md5_bytes(&check)[..hash_bytes] {
            return Err("archive index footer checksum does not match".into());
        }
    }
    Ok(IndexFooter {
        offset_bytes,
        size_bytes,
        key_bytes,
        page_size,
        count,
    })
}

fn be_var(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0u64, |acc, b| (acc << 8) | u64::from(*b))
}

fn read_index_rows(bytes: &[u8]) -> Result<(IndexFooter, Vec<([u8; 16], u64, u64)>), String> {
    let footer = index_footer(bytes)?;
    let row_size = footer.key_bytes + footer.size_bytes + footer.offset_bytes;
    if row_size == 0 {
        return Err("archive index has empty rows".into());
    }
    let per_page = footer.page_size / row_size;
    if per_page == 0 {
        return Err("archive index page cannot hold one entry".into());
    }
    let mut rows = Vec::with_capacity(footer.count.min(bytes.len() / row_size));
    for index in 0..footer.count {
        let page = index / per_page;
        let slot = index % per_page;
        let at = page * footer.page_size + slot * row_size;
        let row = bytes
            .get(at..at + row_size)
            .ok_or("archive index entry is truncated")?;
        let key_bytes = &row[..footer.key_bytes];
        let mut ekey = [0u8; 16];
        ekey[..key_bytes.len()].copy_from_slice(key_bytes);
        let size = be_var(&row[footer.key_bytes..footer.key_bytes + footer.size_bytes]);
        let offset = if footer.offset_bytes == 0 {
            0
        } else {
            be_var(&row[footer.key_bytes + footer.size_bytes..])
        };
        rows.push((ekey, size, offset));
    }
    Ok((footer, rows))
}

pub(crate) fn parse_archive_index(bytes: &[u8]) -> Result<Vec<ArchiveEntry>, String> {
    let (footer, rows) = read_index_rows(bytes)?;
    if footer.offset_bytes == 0 {
        return Err("this is a loose file index, not an archive index".into());
    }
    let mut entries = Vec::with_capacity(rows.len());
    for (ekey, size, offset) in rows {
        if ekey == [0u8; 16] {
            continue;
        }
        if size == 0 {
            continue;
        }
        let size = u32::try_from(size).map_err(|_| "archive entry size is too large")?;
        let offset = u32::try_from(offset).map_err(|_| "archive entry offset is too large")?;
        entries.push(ArchiveEntry { ekey, size, offset });
    }
    if !entries.windows(2).all(|w| w[0].ekey <= w[1].ekey) {
        entries.sort_unstable_by_key(|e| e.ekey);
    }
    Ok(entries)
}

pub(crate) fn parse_file_index(bytes: &[u8]) -> Result<Vec<LooseEntry>, String> {
    let (footer, rows) = read_index_rows(bytes)?;
    if footer.offset_bytes != 0 {
        return Err("this is an archive index, not a loose file index".into());
    }
    let mut entries = Vec::with_capacity(rows.len());
    for (ekey, size, _) in rows {
        if ekey == [0u8; 16] || size == 0 {
            continue;
        }
        let size = u32::try_from(size).map_err(|_| "loose file size is too large")?;
        entries.push(LooseEntry { ekey, size });
    }
    if !entries.windows(2).all(|w| w[0].ekey <= w[1].ekey) {
        entries.sort_unstable_by_key(|e| e.ekey);
    }
    Ok(entries)
}

/* ---------- Manifests and tags ---------- */

#[derive(Debug, Clone)]
pub(crate) struct Tag {
    pub name: String,
    pub kind: u16,
    mask: Vec<u8>,
}

impl Tag {
    pub(crate) fn covers(&self, index: usize) -> bool {
        self.mask
            .get(index / 8)
            .is_some_and(|byte| byte & (0x80 >> (index % 8)) != 0)
    }
}

#[derive(Debug, Clone, Default)]
pub(crate) struct TagSet {
    groups: Vec<Vec<String>>,
    allow: Vec<String>,
}

impl TagSet {
    /// Parses the `Tags` column of `.build.info`: colon-separated alternative
    /// groups, space-separated names, an optional trailing `?`.
    pub(crate) fn parse(column: &str) -> Self {
        let groups = column
            .split(':')
            .map(|group| {
                group
                    .split_whitespace()
                    .map(|name| name.trim_end_matches('?').to_string())
                    .filter(|name| !name.is_empty())
                    .collect::<Vec<_>>()
            })
            .filter(|group: &Vec<String>| !group.is_empty())
            .collect();
        Self { groups, allow: Vec::new() }
    }

    pub(crate) fn with_optional(mut self, names: impl IntoIterator<Item = String>) -> Self {
        self.allow.extend(names);
        self
    }

    pub(crate) fn selection<'a>(&self, tags: &'a [Tag], entries: usize) -> Selection<'a> {
        let groups: Vec<Vec<usize>> = self
            .groups
            .iter()
            .map(|group| {
                group
                    .iter()
                    .filter_map(|name| tags.iter().position(|tag| tag.name == *name))
                    .collect()
            })
            .collect();
        let named = |name: &str| {
            self.groups.iter().flatten().any(|n| n == name)
                || self.allow.iter().any(|allowed| allowed == name)
        };
        let covers_everything = |tag: &Tag| entries > 0 && (0..entries).all(|i| tag.covers(i));
        let gates: Vec<usize> = tags
            .iter()
            .enumerate()
            .filter(|(_, tag)| {
                !named(&tag.name)
                    && !self.allow.iter().any(|a| a == &tag.name)
                    && !tags.iter().any(|t| t.kind == tag.kind && named(&t.name))
                    && !covers_everything(tag)
            })
            .map(|(index, _)| index)
            .collect();
        Selection {
            groups,
            gates,
            tags,
            unconstrained: self.groups.is_empty(),
        }
    }
}

pub(crate) struct Selection<'a> {
    groups: Vec<Vec<usize>>,
    gates: Vec<usize>,
    tags: &'a [Tag],
    unconstrained: bool,
}

impl Selection<'_> {
    pub(crate) fn selects(&self, index: usize) -> bool {
        if self.unconstrained {
            return true;
        }
        if self.gates.iter().any(|&t| self.tags[t].covers(index)) {
            return false;
        }
        self.groups
            .iter()
            .any(|group| !group.is_empty() && group.iter().all(|&t| self.tags[t].covers(index)))
    }
}

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
    what: &'static str,
}

impl<'a> Reader<'a> {
    fn new(bytes: &'a [u8], what: &'static str) -> Self {
        Self { bytes, at: 0, what }
    }

    fn remaining(&self) -> usize {
        self.bytes.len().saturating_sub(self.at)
    }

    fn take(&mut self, n: usize) -> Result<&'a [u8], String> {
        let end = self.at.checked_add(n).ok_or_else(|| format!("{} is truncated", self.what))?;
        if end > self.bytes.len() {
            return Err(format!("{} is truncated", self.what));
        }
        let slice = &self.bytes[self.at..end];
        self.at = end;
        Ok(slice)
    }

    fn u8(&mut self) -> Result<u8, String> {
        Ok(self.take(1)?[0])
    }

    fn u16(&mut self) -> Result<u16, String> {
        Ok(u16::from_be_bytes(self.take(2)?.try_into().unwrap()))
    }

    fn u32(&mut self) -> Result<u32, String> {
        Ok(u32::from_be_bytes(self.take(4)?.try_into().unwrap()))
    }

    fn u40(&mut self) -> Result<u64, String> {
        Ok(be_var(self.take(5)?))
    }

    fn cstring(&mut self) -> Result<String, String> {
        let rest = &self.bytes[self.at.min(self.bytes.len())..];
        let len = rest
            .iter()
            .position(|b| *b == 0)
            .ok_or_else(|| format!("{} has an unterminated string", self.what))?;
        let text = std::str::from_utf8(&rest[..len])
            .map_err(|_| format!("{} has a non-UTF-8 path", self.what))?
            .to_string();
        self.at += len + 1;
        Ok(text)
    }

    fn tags(&mut self, count: usize, entries: usize) -> Result<Vec<Tag>, String> {
        let mask_len = entries.div_ceil(8);
        if mask_len > self.remaining() || count > self.remaining() / (3 + mask_len) {
            return Err(format!("{} has more tags than its bytes can hold", self.what));
        }
        let mut tags = Vec::with_capacity(count);
        for _ in 0..count {
            let name = self.cstring()?;
            let kind = self.u16()?;
            let mask = self.take(mask_len)?.to_vec();
            tags.push(Tag { name, kind, mask });
        }
        Ok(tags)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct InstallEntry {
    pub path: String,
    pub ckey: CKey,
    pub size: u32,
}

impl InstallEntry {
    /// A strictly relative path made of plain file names only. Rejects drive
    /// prefixes, colons, parent components, reserved Windows device names and
    /// trailing dots/spaces that Windows would normalise to another path.
    pub(crate) fn relative_path(&self) -> Option<std::path::PathBuf> {
        let parts: Vec<&str> = self
            .path
            .split(['\\', '/'])
            .filter(|part| !part.is_empty() && *part != ".")
            .collect();
        let safe = !parts.is_empty()
            && parts.iter().all(|part| {
                *part != ".."
                    && !part.contains(':')
                    && !part.ends_with('.')
                    && !part.ends_with(' ')
                    && !part.chars().any(|c| {
                        c.is_control() || matches!(c, '<' | '>' | '"' | '|' | '?' | '*')
                    })
                    && !crate::companion::rockstar::is_reserved_name(part)
            });
        safe.then(|| parts.into_iter().collect())
    }
}

#[derive(Debug, Clone)]
pub(crate) struct InstallManifest {
    tags: Vec<Tag>,
    entries: Vec<InstallEntry>,
}

impl InstallManifest {
    pub(crate) fn parse(bytes: &[u8]) -> Result<Self, String> {
        let mut reader = Reader::new(bytes, "install manifest");
        if reader.take(2)? != b"IN" {
            return Err("install manifest has no IN magic".into());
        }
        let version = reader.u8()?;
        if version != 1 {
            return Err(format!("install manifest version {version} is not supported"));
        }
        let hash_size = usize::from(reader.u8()?);
        if hash_size != 16 {
            return Err("install manifest uses non-MD5 keys".into());
        }
        let tag_count = usize::from(reader.u16()?);
        let entry_count = reader.u32()? as usize;
        // Each entry needs at least a one-byte path, a 16-byte key and a 4-byte
        // size; never pre-allocate from an untrusted count before checking it.
        if entry_count > reader.remaining() / 21 {
            return Err("install manifest entry count exceeds its bytes".into());
        }
        let tags = reader.tags(tag_count, entry_count)?;
        let mut entries = Vec::with_capacity(entry_count);
        for _ in 0..entry_count {
            let path = reader.cstring()?;
            let ckey: CKey = reader.take(16)?.try_into().unwrap();
            let size = reader.u32()?;
            entries.push(InstallEntry { path, ckey, size });
        }
        Ok(Self { tags, entries })
    }

    pub(crate) fn select(&self, tags: &TagSet) -> Vec<&InstallEntry> {
        let selection = tags.selection(&self.tags, self.entries.len());
        self.entries
            .iter()
            .enumerate()
            .filter(|(index, _)| selection.selects(*index))
            .map(|(_, entry)| entry)
            .collect()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct DownloadEntry {
    pub ekey: EKey,
    pub size: u64,
    pub priority: i8,
}

#[derive(Debug, Clone)]
pub(crate) struct DownloadManifest {
    tags: Vec<Tag>,
    entries: Vec<DownloadEntry>,
}

impl DownloadManifest {
    pub(crate) fn parse(bytes: &[u8]) -> Result<Self, String> {
        let mut reader = Reader::new(bytes, "download manifest");
        if reader.take(2)? != b"DL" {
            return Err("download manifest has no DL magic".into());
        }
        let version = reader.u8()?;
        if !(1..=3).contains(&version) {
            return Err(format!("download manifest version {version} is not supported"));
        }
        if reader.u8()? != 16 {
            return Err("download manifest uses non-MD5 keys".into());
        }
        let has_checksum = reader.u8()? != 0;
        let entry_count = reader.u32()? as usize;
        let tag_count = usize::from(reader.u16()?);
        let flag_size = if version >= 2 { usize::from(reader.u8()?) } else { 0 };
        let base_priority = if version >= 3 {
            let base = reader.u8()? as i8;
            reader.take(3)?;
            base
        } else {
            0
        };
        let per_entry = 22usize
            .saturating_add(if has_checksum { 4 } else { 0 })
            .saturating_add(flag_size);
        if entry_count > reader.remaining() / per_entry.max(1) {
            return Err("download manifest entry count exceeds its bytes".into());
        }
        let mut entries = Vec::with_capacity(entry_count);
        for _ in 0..entry_count {
            let ekey: EKey = reader.take(16)?.try_into().unwrap();
            let size = reader.u40()?;
            let priority = (reader.u8()? as i8).saturating_sub(base_priority);
            if has_checksum {
                reader.take(4)?;
            }
            if flag_size > 0 {
                reader.take(flag_size)?;
            }
            entries.push(DownloadEntry { ekey, size, priority });
        }
        let tags = reader.tags(tag_count, entry_count)?;
        Ok(Self { tags, entries })
    }

    pub(crate) fn select(&self, tags: &TagSet) -> Vec<DownloadEntry> {
        let selection = tags.selection(&self.tags, self.entries.len());
        let mut selected: Vec<DownloadEntry> = self
            .entries
            .iter()
            .enumerate()
            .filter(|(index, _)| selection.selects(*index))
            .map(|(_, entry)| *entry)
            .collect();
        selected.sort_unstable_by_key(|entry| (entry.priority, entry.ekey));
        selected
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lookup3_matches_agent_index_hashes() {
        let header = hex_decode("070000000405091e000000c0ff000000").unwrap();
        assert_eq!(hashlittle(&header, 0), 0x1bc0_046b);
        let entry = hex_decode("0a000093dbd9d8b44300000000001e000000").unwrap();
        let (pc, _pb) = hashlittle2(&entry, 0, 0);
        assert_eq!(pc, 0xdd94_f2e3);
    }

    #[test]
    fn keyrings_parse_named_keys() {
        let keys = parse_keyring("# Keyring\nkey-4eb4869f95f23b53 = c9316739348dcc033aa8112f9a3acf5d\n");
        let name = u64::from_le_bytes(hex_decode("4eb4869f95f23b53").unwrap().try_into().unwrap());
        assert_eq!(
            keys.get(&name).map(|key| hex_encode(key)).as_deref(),
            Some("c9316739348dcc033aa8112f9a3acf5d")
        );
    }

    #[test]
    fn blte_decodes_plain_and_zlib_chunks() {
        // Header-less BLTE: magic + zero header, then one N chunk.
        let mut plain = Vec::from(*b"BLTE");
        plain.extend_from_slice(&0u32.to_be_bytes());
        plain.push(b'N');
        plain.extend_from_slice(b"hello");
        assert_eq!(blte_decode(&plain, &HashMap::new()).unwrap(), b"hello");

        // Header table with one zlib chunk (format 0x0f).
        use flate2::write::ZlibEncoder;
        use flate2::Compression;
        use std::io::Write;
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(b"zlib payload").unwrap();
        let compressed = encoder.finish().unwrap();
        let mut chunk = vec![b'Z'];
        chunk.extend_from_slice(&compressed);
        let mut encoded = Vec::from(*b"BLTE");
        encoded.extend_from_slice(&36u32.to_be_bytes()); // 8 + 4 + 24
        encoded.push(0x0f);
        encoded.extend_from_slice(&1u32.to_be_bytes()[1..]); // u24 count
        encoded.extend_from_slice(&(chunk.len() as u32).to_be_bytes());
        encoded.extend_from_slice(&(b"zlib payload".len() as u32).to_be_bytes());
        encoded.extend_from_slice(&[0u8; 16]); // checksum is not checked
        encoded.extend_from_slice(&chunk);
        assert_eq!(blte_decode(&encoded, &HashMap::new()).unwrap(), b"zlib payload");
    }

    #[test]
    fn archive_and_file_indices_parse() {
        fn build_index(rows: &[(&[u8], u32, u32)], offset_bytes: usize, key_bytes: usize) -> Vec<u8> {
            let row_size = key_bytes + 4 + offset_bytes;
            let per_page = 4096 / row_size;
            let pages = rows.len().div_ceil(per_page);
            let mut out = vec![0u8; pages * 4096];
            for (i, (key, size, offset)) in rows.iter().enumerate() {
                let at = (i / per_page) * 4096 + (i % per_page) * row_size;
                out[at..at + key.len()].copy_from_slice(key);
                out[at + key_bytes..at + key_bytes + 4].copy_from_slice(&size.to_be_bytes());
                if offset_bytes > 0 {
                    let bytes = offset.to_be_bytes();
                    out[at + key_bytes + 4..at + key_bytes + 4 + offset_bytes]
                        .copy_from_slice(&bytes[4 - offset_bytes..]);
                }
            }
            let mut footer = vec![0u8; 28];
            footer[8] = 1;
            footer[11] = 4;
            footer[12] = offset_bytes as u8;
            footer[13] = 4;
            footer[14] = key_bytes as u8;
            footer[15] = 8;
            footer[16..20].copy_from_slice(&(rows.len() as u32).to_le_bytes());
            let mut check = [0u8; 20];
            check[..12].copy_from_slice(&footer[8..20]);
            let hash = md5_bytes(&check);
            footer[20..28].copy_from_slice(&hash[..8]);
            out.extend_from_slice(&footer);
            out
        }
        let key1 = hex_decode("11111111111111111111111111111111").unwrap();
        let key2 = hex_decode("22222222222222222222222222222222").unwrap();
        let archive = build_index(&[(&key1, 100, 5), (&key2, 200, 105)], 4, 16);
        let entries = parse_archive_index(&archive).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].size, 100);
        assert_eq!(entries[0].offset, 5);
        let loose = build_index(&[(&key1, 77, 0)], 0, 16);
        let entries = parse_file_index(&loose).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].size, 77);
    }

    #[test]
    fn tag_selection_uses_msb_bits_and_gates_unselected_categories() {
        // Three entries: entry 0 is Windows+enUS, entry 1 is macOS+enUS, entry 2
        // is optional HighRes content.
        let tags = vec![
            Tag { name: "Windows".into(), kind: 1, mask: vec![0b1000_0000] },
            Tag { name: "OSX".into(), kind: 1, mask: vec![0b0100_0000] },
            Tag { name: "enUS".into(), kind: 3, mask: vec![0b1100_0000] },
            Tag { name: "HighRes".into(), kind: 0x4000, mask: vec![0b0010_0000] },
        ];
        let selection = TagSet::parse("Windows US? enUS speech?:Windows enUS text?").selection(&tags, 3);
        assert!(selection.selects(0));
        assert!(!selection.selects(1));
        assert!(!selection.selects(2));
    }

    #[test]
    fn install_and_download_manifests_parse() {
        let mut install = Vec::new();
        install.extend_from_slice(b"IN");
        install.extend_from_slice(&[1, 16]);
        install.extend_from_slice(&1u16.to_be_bytes());
        install.extend_from_slice(&1u32.to_be_bytes());
        install.extend_from_slice(b"Windows\0");
        install.extend_from_slice(&1u16.to_be_bytes());
        install.push(0b1000_0000);
        install.extend_from_slice(b"Game.exe\0");
        install.extend_from_slice(&[7u8; 16]);
        install.extend_from_slice(&123u32.to_be_bytes());
        let parsed = InstallManifest::parse(&install).unwrap();
        assert_eq!(parsed.select(&TagSet::parse("Windows")).len(), 1);
        assert_eq!(parsed.select(&TagSet::parse("OSX")).len(), 0);

        let mut download = Vec::new();
        download.extend_from_slice(b"DL");
        download.extend_from_slice(&[1, 16, 0]);
        download.extend_from_slice(&1u32.to_be_bytes());
        download.extend_from_slice(&1u16.to_be_bytes());
        download.extend_from_slice(&[9u8; 16]);
        download.extend_from_slice(&[0, 0, 0, 0, 42]); // u40 size
        download.push(1); // priority
        download.extend_from_slice(b"Windows\0");
        download.extend_from_slice(&1u16.to_be_bytes());
        download.push(0b1000_0000);
        let parsed = DownloadManifest::parse(&download).unwrap();
        let selected = parsed.select(&TagSet::parse("Windows"));
        assert_eq!(selected.len(), 1);
        assert_eq!(selected[0].size, 42);
    }

    #[test]
    fn install_paths_reject_drive_prefixes_colons_and_reserved_names() {
        let entry = |path: &str| InstallEntry {
            path: path.to_string(),
            ckey: [0u8; 16],
            size: 0,
        };
        assert!(entry("C:/Windows/evil.exe").relative_path().is_none());
        assert!(entry("C:evil.exe").relative_path().is_none());
        assert!(entry("folder/file:stream").relative_path().is_none());
        assert!(entry("folder/CON").relative_path().is_none());
        assert!(entry("folder/name.").relative_path().is_none());
        assert!(entry("../escape.exe").relative_path().is_none());
        assert_eq!(
            entry("folder\\file.bin").relative_path().unwrap(),
            std::path::PathBuf::from("folder").join("file.bin")
        );
    }

    #[test]
    fn huge_manifest_counts_are_rejected_without_allocating() {
        let mut install = Vec::new();
        install.extend_from_slice(b"IN");
        install.extend_from_slice(&[1, 16]);
        install.extend_from_slice(&0u16.to_be_bytes());
        install.extend_from_slice(&0xffff_ffffu32.to_be_bytes());
        assert!(InstallManifest::parse(&install).is_err());

        let mut download = Vec::new();
        download.extend_from_slice(b"DL");
        download.extend_from_slice(&[1, 16, 0]);
        download.extend_from_slice(&0xffff_ffffu32.to_be_bytes());
        download.extend_from_slice(&0u16.to_be_bytes());
        assert!(DownloadManifest::parse(&download).is_err());
    }
}
