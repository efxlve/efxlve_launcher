//! Local CASC store writer for the direct Battle.net installer.
//!
//! Every file the CDN serves as a BLTE blob is stored in `Data/data/data.NNN`
//! behind a 30-byte envelope and indexed by one of sixteen v7 `.idx` journals.
//! The envelope checksums and the marker slots at the start of every archive
//! are the parts Agent validates; the layouts follow the public CASC format.

use std::fs::File;
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use super::format::{hashlittle, hashlittle2, EKey};

pub(crate) const KEY_BYTES: usize = 9;
pub(crate) const ENTRY_HEADER: usize = 30;
pub(crate) const ARCHIVE_RESERVED: usize = 16 * ENTRY_HEADER;
const ENTRY_SIZE: usize = 18;
const MAX_ARCHIVE_SIZE: u64 = 1 << 30;
const MAX_ARCHIVE_ID: u16 = (1 << 10) - 1;
const FIRST_GENERATION: u32 = 0x32;
const SIZE_GRANULARITY: usize = 65_536;
const KMT_RESERVE: usize = 65_536;
const ARCHIVE_MARKER_SUFFIX: [u8; 7] = [0x00, 0x7e, 0xc0, 0x16, 0xa8, 0x90, 0x21];

const CHECKSUM_TABLE: [u32; 16] = [
    0x0493_96b8,
    0x72a8_2a9b,
    0xee62_6cca,
    0x9917_754f,
    0x15de_40b1,
    0xf5a8_a9b6,
    0x421e_ac7e,
    0xa9d5_5c9a,
    0x317f_d40c,
    0x04fa_f80d,
    0x3d6b_e971,
    0x5293_3cfd,
    0x27f6_4b7d,
    0xc6f5_c11b,
    0xd575_7e3a,
    0x6c38_8745,
];

fn checksum_b(header: &[u8], archive_id: u16, archive_offset: u32) -> u32 {
    let offset = (archive_offset & 0x3fff_ffff) | ((u32::from(archive_id) & 3) << 30);
    let seed = offset.wrapping_add(ENTRY_HEADER as u32);
    let encoded = CHECKSUM_TABLE[(seed & 0xf) as usize] ^ seed;
    let mut hashed = [0u8; 4];
    for (i, byte) in (0u32..).zip(header.iter().take(0x1a)) {
        hashed[(i.wrapping_add(offset) & 3) as usize] ^= *byte;
    }
    let encoded = encoded.to_le_bytes();
    let mut out = [0u8; 4];
    for j in 0u32..4 {
        let i = j.wrapping_add(0x1a).wrapping_add(offset);
        out[j as usize] = hashed[(i & 3) as usize] ^ encoded[(i & 3) as usize];
    }
    u32::from_le_bytes(out)
}

/// Builds the 30-byte header placed in front of a BLTE blob in `data.NNN`.
pub(crate) fn entry_header(key: &[u8; KEY_BYTES], size: u32, archive_id: u16, offset: u32) -> [u8; ENTRY_HEADER] {
    let mut out = [0u8; ENTRY_HEADER];
    for (i, byte) in key.iter().enumerate() {
        out[15 - i] = *byte;
    }
    out[0x10..0x14].copy_from_slice(&size.to_le_bytes());
    // flags at 0x14..0x16 stay zero
    let a = hashlittle(&out[..0x16], 0x3d6b_e971);
    out[0x16..0x1a].copy_from_slice(&a.to_le_bytes());
    let b = checksum_b(&out, archive_id, offset);
    out[0x1a..0x1e].copy_from_slice(&b.to_le_bytes());
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct StoreEntry {
    pub key: [u8; KEY_BYTES],
    pub archive_id: u16,
    pub offset: u32,
    pub size: u32,
}

impl StoreEntry {
    pub(crate) fn bucket(&self) -> u8 {
        let folded = self.key.iter().fold(0u8, |acc, byte| acc ^ byte);
        (folded & 0x0f) ^ (folded >> 4)
    }

    pub(crate) fn is_archive_marker(&self) -> bool {
        self.size == ENTRY_HEADER as u32
            && self.offset % ENTRY_HEADER as u32 == 0
            && self.offset / (ENTRY_HEADER as u32) < 16
    }

    fn archive_marker(archive_id: u16, bucket: u8) -> Self {
        let mut key = [0u8; KEY_BYTES];
        key[1] = archive_id as u8;
        key[2..].copy_from_slice(&ARCHIVE_MARKER_SUFFIX);
        Self {
            key,
            archive_id,
            offset: u32::from(bucket) * ENTRY_HEADER as u32,
            size: ENTRY_HEADER as u32,
        }
    }

    fn to_bytes(self) -> Result<[u8; ENTRY_SIZE], String> {
        if self.offset > 0x3fff_ffff || self.archive_id > MAX_ARCHIVE_ID {
            return Err("CASC entry cannot be addressed by a v7 index".into());
        }
        let mut out = [0u8; ENTRY_SIZE];
        out[..KEY_BYTES].copy_from_slice(&self.key);
        out[KEY_BYTES] = (self.archive_id >> 2) as u8;
        let low = ((u32::from(self.archive_id) & 0b11) << 30) | (self.offset & 0x3fff_ffff);
        out[KEY_BYTES + 1..KEY_BYTES + 5].copy_from_slice(&low.to_be_bytes());
        out[KEY_BYTES + 5..].copy_from_slice(&self.size.to_le_bytes());
        Ok(out)
    }

    fn from_bytes(bytes: &[u8]) -> Self {
        let mut key = [0u8; KEY_BYTES];
        key.copy_from_slice(&bytes[..KEY_BYTES]);
        let high = u32::from(bytes[KEY_BYTES]);
        let low = u32::from_be_bytes(bytes[KEY_BYTES + 1..KEY_BYTES + 5].try_into().unwrap());
        let size = u32::from_le_bytes(bytes[KEY_BYTES + 5..ENTRY_SIZE].try_into().unwrap());
        Self {
            key,
            archive_id: ((high << 2) | (low >> 30)) as u16,
            offset: low & 0x3fff_ffff,
            size,
        }
    }
}

pub(crate) fn archive_name(archive_id: u16) -> String {
    format!("data.{archive_id:03}")
}

pub(crate) fn archive_path(data_dir: &Path, archive_id: u16) -> PathBuf {
    data_dir.join(archive_name(archive_id))
}

fn index_file_name(bucket: u8, sequence: u32) -> String {
    format!("{bucket:02x}{sequence:08x}.idx")
}

fn parse_index_file_name(name: &str) -> Option<(u8, u32)> {
    let body = name.strip_suffix(".idx")?;
    if body.len() != 10 || !body.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let bucket = u8::from_str_radix(&body[..2], 16).ok()?;
    let sequence = u32::from_str_radix(&body[2..], 16).ok()?;
    Some((bucket, sequence))
}

fn latest_generation(data_dir: &Path, bucket: u8) -> Option<u32> {
    let mut best = None;
    for entry in std::fs::read_dir(data_dir).ok()?.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if let Some((b, sequence)) = parse_index_file_name(&name) {
            if b == bucket && best.map_or(true, |current| sequence > current) {
                best = Some(sequence);
            }
        }
    }
    best
}

fn entries_hash(entries: &[u8]) -> u32 {
    let mut pc = 0u32;
    let mut pb = 0u32;
    for chunk in entries.chunks_exact(ENTRY_SIZE) {
        let (next_pc, next_pb) = hashlittle2(chunk, pc, pb);
        pc = next_pc;
        pb = next_pb;
    }
    pc
}

fn encode_index(bucket: u8, entries: &[StoreEntry]) -> Result<Vec<u8>, String> {
    let mut body = Vec::with_capacity(16);
    body.extend_from_slice(&7u16.to_le_bytes());
    body.push(bucket);
    body.push(0);
    body.push(4);
    body.push(5);
    body.push(KEY_BYTES as u8);
    body.push(30);
    // One block-table pair like Agent's small stores.
    body.extend_from_slice(&0x0000_00c0u32.to_be_bytes());
    body.extend_from_slice(&0xff00_0000u32.to_be_bytes());
    let data_offset = (8 + body.len() + 15) & !15;

    let mut encoded_entries = Vec::with_capacity(entries.len() * ENTRY_SIZE);
    for entry in entries {
        encoded_entries.extend_from_slice(&entry.to_bytes()?);
    }
    let total = data_offset + 8 + encoded_entries.len();
    let file_size = (total + KMT_RESERVE).div_ceil(SIZE_GRANULARITY) * SIZE_GRANULARITY;

    let mut out = Vec::with_capacity(file_size);
    out.extend_from_slice(&(body.len() as u32).to_le_bytes());
    out.extend_from_slice(&hashlittle(&body, 0).to_le_bytes());
    out.extend_from_slice(&body);
    out.resize(data_offset, 0);
    out.extend_from_slice(&(encoded_entries.len() as u32).to_le_bytes());
    out.extend_from_slice(&entries_hash(&encoded_entries).to_le_bytes());
    out.extend_from_slice(&encoded_entries);
    out.resize(file_size, 0);
    Ok(out)
}

fn decode_index(bytes: &[u8]) -> Result<Vec<StoreEntry>, String> {
    if bytes.len() < 0x28 {
        return Err("CASC index is too short".into());
    }
    let entries_size = u32::from_le_bytes(bytes[0x20..0x24].try_into().unwrap()) as usize;
    if entries_size % ENTRY_SIZE != 0 || 0x28 + entries_size > bytes.len() {
        return Err("CASC index entry section is invalid".into());
    }
    let mut out = Vec::with_capacity(entries_size / ENTRY_SIZE);
    for chunk in bytes[0x28..0x28 + entries_size].chunks_exact(ENTRY_SIZE) {
        out.push(StoreEntry::from_bytes(chunk));
    }
    Ok(out)
}

fn prune_old_generations(data_dir: &Path, bucket: u8, keep: u32) {
    let Ok(entries) = std::fs::read_dir(data_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if let Some((b, sequence)) = parse_index_file_name(&name) {
            if b == bucket && sequence != keep {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
}

pub(crate) struct StoreSummary {
    pub files: usize,
    pub bytes: u64,
}

pub(crate) struct StoreWriter {
    data_dir: PathBuf,
    indices: [Vec<StoreEntry>; 16],
    archive_id: u16,
    archive: Option<BufWriter<File>>,
    offset: u64,
    max_archive: u64,
    files: usize,
    bytes: u64,
    next_generation: [u32; 16],
    completed: bool,
}

impl StoreWriter {
    pub(crate) fn create(data_dir: impl Into<PathBuf>) -> Result<Self, String> {
        let data_dir = data_dir.into();
        std::fs::create_dir_all(&data_dir).map_err(|e| format!("create CASC data folder: {e}"))?;
        let mut indices: [Vec<StoreEntry>; 16] = std::array::from_fn(|_| Vec::new());
        let mut next_generation = [FIRST_GENERATION; 16];
        for bucket in 0..16u8 {
            if let Some(sequence) = latest_generation(&data_dir, bucket) {
                next_generation[bucket as usize] = sequence.saturating_add(1).max(FIRST_GENERATION);
                let path = data_dir.join(index_file_name(bucket, sequence));
                if let Ok(bytes) = std::fs::read(&path) {
                    if let Ok(mut entries) = decode_index(&bytes) {
                        entries.sort_unstable_by(|a, b| a.key.cmp(&b.key));
                        entries.dedup_by(|a, b| a.key == b.key);
                        indices[bucket as usize] = entries;
                    }
                }
            }
        }
        let highest_archive = std::fs::read_dir(&data_dir)
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                name.strip_prefix("data.")
                    .and_then(|number| number.parse::<u16>().ok())
            })
            .max();
        let archive_id = highest_archive.map_or(0, |id| id.saturating_add(1));
        Ok(Self {
            data_dir,
            indices,
            archive_id,
            archive: None,
            offset: 0,
            max_archive: MAX_ARCHIVE_SIZE,
            files: 0,
            bytes: 0,
            next_generation,
            completed: false,
        })
    }

    #[cfg(test)]
    pub(crate) fn with_max_archive_size(mut self, bytes: u64) -> Self {
        self.max_archive = bytes.min(MAX_ARCHIVE_SIZE);
        self
    }

    pub(crate) fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    fn find(&self, key: &[u8; KEY_BYTES]) -> Option<StoreEntry> {
        let bucket = {
            let folded = key.iter().fold(0u8, |acc, byte| acc ^ byte);
            (folded & 0x0f) ^ (folded >> 4)
        };
        let entries = &self.indices[bucket as usize];
        entries
            .binary_search_by(|entry| entry.key.cmp(key))
            .ok()
            .map(|index| entries[index])
    }

    pub(crate) fn contains(&self, ekey: &EKey) -> bool {
        let key: [u8; KEY_BYTES] = ekey[..KEY_BYTES].try_into().unwrap();
        self.find(&key).is_some_and(|entry| !entry.is_archive_marker())
    }

    pub(crate) fn lookup(&self, ekey: &EKey) -> Option<StoreEntry> {
        let key: [u8; KEY_BYTES] = ekey[..KEY_BYTES].try_into().unwrap();
        self.find(&key).filter(|entry| !entry.is_archive_marker())
    }

    pub(crate) fn write(&mut self, ekey: &EKey, blte: &[u8]) -> Result<StoreEntry, String> {
        let key: [u8; KEY_BYTES] = ekey[..KEY_BYTES].try_into().unwrap();
        if let Some(existing) = self.find(&key) {
            if !existing.is_archive_marker() {
                return Ok(existing);
            }
        }
        let total = (ENTRY_HEADER + blte.len()) as u64;
        if total > self.max_archive {
            return Err("CASC entry is larger than one archive".into());
        }
        if self.archive.is_none() || self.offset + total > self.max_archive {
            self.roll_archive()?;
        }
        let offset = self.offset as u32;
        let header = entry_header(&key, total as u32, self.archive_id, offset);
        {
            let archive = self.archive.as_mut().expect("archive open");
            archive
                .write_all(&header)
                .and_then(|()| archive.write_all(blte))
                .map_err(|e| format!("write CASC archive: {e}"))?;
        }
        self.offset += total;
        self.files += 1;
        self.bytes += total;
        let entry = StoreEntry {
            key,
            archive_id: self.archive_id,
            offset,
            size: total as u32,
        };
        let bucket = entry.bucket() as usize;
        let entries = &mut self.indices[bucket];
        match entries.binary_search_by(|row| row.key.cmp(&key)) {
            Ok(index) => entries[index] = entry,
            Err(index) => entries.insert(index, entry),
        }
        Ok(entry)
    }

    fn roll_archive(&mut self) -> Result<(), String> {
        let had_open = self.archive.is_some();
        if let Some(mut open) = self.archive.take() {
            open.flush()
                .and_then(|()| open.get_ref().sync_all())
                .map_err(|e| format!("flush CASC archive: {e}"))?;
        }
        if had_open {
            self.archive_id = self.archive_id.saturating_add(1);
        }
        if self.archive_id > MAX_ARCHIVE_ID {
            return Err("CASC archive number limit reached".into());
        }
        let path = archive_path(&self.data_dir, self.archive_id);
        let file = File::create(&path).map_err(|e| format!("create {}: {e}", path.display()))?;
        let mut archive = BufWriter::new(file);
        // One valid 30-byte marker header per bucket at the head of the archive.
        for bucket in 0..16u8 {
            let marker = StoreEntry::archive_marker(self.archive_id, bucket);
            let header = entry_header(&marker.key, marker.size, self.archive_id, marker.offset);
            archive
                .write_all(&header)
                .map_err(|e| format!("write archive markers: {e}"))?;
            let entries = &mut self.indices[bucket as usize];
            match entries.binary_search_by(|row| row.key.cmp(&marker.key)) {
                Ok(index) => entries[index] = marker,
                Err(index) => entries.insert(index, marker),
            }
        }
        self.archive = Some(archive);
        self.offset = ARCHIVE_RESERVED as u64;
        Ok(())
    }

    pub(crate) fn checkpoint(&mut self) -> Result<(), String> {
        if let Some(archive) = self.archive.as_mut() {
            archive
                .flush()
                .and_then(|()| archive.get_ref().sync_all())
                .map_err(|e| format!("flush CASC archive: {e}"))?;
        }
        self.write_indices()
    }

    pub(crate) fn finish(&mut self) -> Result<StoreSummary, String> {
        if let Some(mut archive) = self.archive.take() {
            archive
                .flush()
                .and_then(|()| archive.get_ref().sync_all())
                .map_err(|e| format!("flush CASC archive: {e}"))?;
        }
        self.write_indices()?;
        self.completed = true;
        Ok(StoreSummary {
            files: self.files,
            bytes: self.bytes,
        })
    }

    fn write_indices(&mut self) -> Result<(), String> {
        for bucket in 0..16u8 {
            let sequence = self.next_generation[bucket as usize];
            let bytes = encode_index(bucket, &self.indices[bucket as usize])?;
            let path = self.data_dir.join(index_file_name(bucket, sequence));
            let temp = self.data_dir.join(format!(
                "{:02x}{:08x}.tmp",
                bucket, sequence
            ));
            std::fs::write(&temp, &bytes).map_err(|e| format!("write {}: {e}", temp.display()))?;
            if path.exists() {
                let _ = std::fs::remove_file(&path);
            }
            std::fs::rename(&temp, &path).map_err(|e| format!("publish {}: {e}", path.display()))?;
            prune_old_generations(&self.data_dir, bucket, sequence);
            self.next_generation[bucket as usize] = sequence.saturating_add(1);
        }
        Ok(())
    }
}

impl Drop for StoreWriter {
    fn drop(&mut self) {
        // A failed or cancelled turn must still leave the entries written so
        // far in the indices; otherwise the next run starts from the previous
        // checkpoint and rediscovers every downloaded BLTE as an orphan.
        if !self.completed {
            let _ = self.finish();
        }
    }
}

/// Reads the raw BLTE bytes of one stored entry, skipping its 30-byte header.
pub(crate) fn read_entry_blte(data_dir: &Path, entry: &StoreEntry) -> Result<Vec<u8>, String> {
    let path = archive_path(data_dir, entry.archive_id);
    let mut file = File::open(&path).map_err(|e| format!("open {}: {e}", path.display()))?;
    file.seek(SeekFrom::Start(u64::from(entry.offset)))
        .map_err(|e| format!("seek {}: {e}", path.display()))?;
    let mut header = [0u8; ENTRY_HEADER];
    file.read_exact(&mut header)
        .map_err(|e| format!("read entry header in {}: {e}", path.display()))?;
    let stored_size = u32::from_le_bytes(header[0x10..0x14].try_into().unwrap());
    if stored_size != entry.size || entry.size < ENTRY_HEADER as u32 {
        return Err("CASC entry header size does not match its index".into());
    }
    let mut payload = vec![0u8; entry.size as usize - ENTRY_HEADER];
    file.read_exact(&mut payload)
        .map_err(|e| format!("read entry payload in {}: {e}", path.display()))?;
    Ok(payload)
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::format::md5_bytes;

    #[test]
    fn entry_header_matches_a_real_agent_header() {
        let key: [u8; KEY_BYTES] = [0x00, 0x00, 0x52, 0xe5, 0x14, 0xf8, 0x9d, 0x30, 0x2b];
        let expected: [u8; ENTRY_HEADER] = [
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x2b, 0x30, 0x9d, 0xf8, 0x14, 0xe5, 0x52,
            0x00, 0x00, 0xb3, 0x47, 0x00, 0x00, 0x00, 0x00, 0x6b, 0xa2, 0x1c, 0x91, 0x8b, 0x9d,
            0x63, 0xe3,
        ];
        assert_eq!(entry_header(&key, 18_355, 27, 1_049_269_890), expected);
    }

    #[test]
    fn written_store_round_trips_through_its_indices() {
        let dir = std::env::temp_dir().join(format!("efxlve-bnet-store-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let data_dir = dir.join("Data").join("data");
        let mut writer = StoreWriter::create(&data_dir).unwrap();
        let mut payloads = Vec::new();
        for n in 0..25u8 {
            let mut ekey = [0u8; 16];
            ekey[0] = n;
            ekey[9] = n.wrapping_mul(7).wrapping_add(1);
            let payload = format!("payload-{n}").into_bytes();
            let blte = {
                let mut encoded = Vec::from(*b"BLTE");
                encoded.extend_from_slice(&0u32.to_be_bytes());
                encoded.push(b'N');
                encoded.extend_from_slice(&payload);
                encoded
            };
            let entry = writer.write(&ekey, &blte).unwrap();
            payloads.push((ekey, entry, payload));
        }
        let summary = writer.finish().unwrap();
        assert_eq!(summary.files, 25);
        assert!(writer.contains(&payloads[0].0));
        let raw = read_entry_blte(&data_dir, &payloads[0].1).unwrap();
        assert_eq!(raw, {
            let mut encoded = Vec::from(*b"BLTE");
            encoded.extend_from_slice(&0u32.to_be_bytes());
            encoded.push(b'N');
            encoded.extend_from_slice(&payloads[0].2);
            encoded
        });
        // Every bucket has one index file and every archive has 16 markers.
        let idx_files: Vec<_> = std::fs::read_dir(&data_dir)
            .unwrap()
            .flatten()
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(".idx"))
            .collect();
        assert_eq!(idx_files.len(), 16);
        let mut marker_count = 0usize;
        for bucket in 0..16u8 {
            let sequence = latest_generation(&data_dir, bucket).unwrap();
            let bytes = std::fs::read(data_dir.join(index_file_name(bucket, sequence))).unwrap();
            let entries = decode_index(&bytes).unwrap();
            marker_count += entries.iter().filter(|entry| entry.is_archive_marker()).count();
            assert_eq!(
                u32::from_le_bytes(bytes[4..8].try_into().unwrap()),
                hashlittle(&bytes[8..24], 0)
            );
            let size = u32::from_le_bytes(bytes[0x20..0x24].try_into().unwrap()) as usize;
            let body = &bytes[0x28..0x28 + size];
            assert_eq!(
                u32::from_le_bytes(bytes[0x24..0x28].try_into().unwrap()),
                entries_hash(body)
            );
        }
        assert_eq!(marker_count, 16);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn archives_roll_over_before_the_offset_limit() {
        let dir = std::env::temp_dir().join(format!("efxlve-bnet-roll-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut writer = StoreWriter::create(dir.join("Data").join("data"))
            .unwrap()
            .with_max_archive_size(560);
        for n in 0..8u8 {
            let mut ekey = [0u8; 16];
            ekey[0] = n;
            writer.write(&ekey, &[b'B', b'L', b'T', b'E', 0, 0, 0, 0, b'N']).unwrap();
        }
        writer.finish().unwrap();
        let data_files: Vec<_> = std::fs::read_dir(dir.join("Data").join("data"))
            .unwrap()
            .flatten()
            .filter(|entry| entry.file_name().to_string_lossy().starts_with("data."))
            .collect();
        assert!(data_files.len() >= 3);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn md5_known_vector() {
        assert_eq!(
            super::super::format::hex_encode(&md5_bytes(b"abc")),
            "900150983cd24fb0d6963f7d28e17f72"
        );
    }
}
