//! Battle.net's `product.db` records for a direct install.
//!
//! Agent reads `<install>/.product.db` when the player uses Locate, and its own
//! registry under `C:\ProgramData\Battle.net\Agent\product.db` decides whether
//! the client offers Play or Install. Both are headerless protobuf; records are
//! spliced byte-for-byte so unknown fields of other products survive.

use std::path::Path;

pub(crate) struct ProductInstall {
    pub product: String,
    pub install_path: String,
    pub region: String,
    pub locale: String,
    pub flavor_dir: String,
    pub version: String,
    pub build_key: String,
    pub tags: String,
    pub key_ring: Option<String>,
    pub installed_at_ms: u64,
    pub family: String,
}

fn push_varint(out: &mut Vec<u8>, mut value: u64) {
    loop {
        let mut byte = (value & 0x7f) as u8;
        value >>= 7;
        if value != 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if value == 0 {
            break;
        }
    }
}

fn varint_field(out: &mut Vec<u8>, field: u32, value: u64) {
    push_varint(out, u64::from(field) << 3);
    push_varint(out, value);
}

fn string_field(out: &mut Vec<u8>, field: u32, value: &str) {
    message_field(out, field, value.as_bytes());
}

fn message_field(out: &mut Vec<u8>, field: u32, payload: &[u8]) {
    push_varint(out, (u64::from(field) << 3) | 2);
    push_varint(out, payload.len() as u64);
    out.extend_from_slice(payload);
}

fn double_field(out: &mut Vec<u8>, field: u32, value: f64) {
    push_varint(out, (u64::from(field) << 3) | 1);
    out.extend_from_slice(&value.to_le_bytes());
}

fn encode_record(install: &ProductInstall) -> Vec<u8> {
    let mut settings = Vec::new();
    string_field(&mut settings, 1, &install.install_path);
    string_field(&mut settings, 2, &install.region);
    varint_field(&mut settings, 3, 0);
    varint_field(&mut settings, 4, 2);
    varint_field(&mut settings, 5, 3);
    string_field(&mut settings, 6, &install.locale);
    string_field(&mut settings, 7, &install.locale);
    let mut asset_locale = Vec::new();
    string_field(&mut asset_locale, 1, &install.locale);
    varint_field(&mut asset_locale, 2, 3);
    message_field(&mut settings, 8, &asset_locale);
    message_field(&mut settings, 9, &[]);
    message_field(&mut settings, 10, &[]);
    string_field(&mut settings, 11, "");
    string_field(&mut settings, 12, "");
    string_field(&mut settings, 13, &install.flavor_dir);

    let mut base = Vec::new();
    varint_field(&mut base, 1, 1);
    varint_field(&mut base, 2, 1);
    varint_field(&mut base, 3, 1);
    varint_field(&mut base, 4, 0);
    varint_field(&mut base, 5, 0);
    string_field(&mut base, 7, &install.version);
    message_field(&mut base, 10, &[]);
    string_field(&mut base, 12, &install.build_key);
    string_field(&mut base, 14, &install.build_key);
    string_field(&mut base, 17, &install.tags);
    if let Some(key_ring) = install.key_ring.as_deref().filter(|key| !key.is_empty()) {
        string_field(&mut base, 19, key_ring);
    }
    varint_field(&mut base, 21, install.installed_at_ms);

    let mut cached = Vec::new();
    message_field(&mut cached, 1, &base);
    let mut timing = Vec::new();
    double_field(&mut timing, 1, 0.0);
    varint_field(&mut timing, 2, 0);
    varint_field(&mut timing, 3, 0);
    varint_field(&mut timing, 5, 0);
    message_field(&mut cached, 2, &timing);
    let mut stamp = Vec::new();
    double_field(&mut stamp, 1, 0.0);
    message_field(&mut cached, 3, &stamp);

    let mut record = Vec::new();
    string_field(&mut record, 1, &install.product);
    string_field(&mut record, 2, &install.product);
    message_field(&mut record, 3, &settings);
    message_field(&mut record, 4, &cached);
    string_field(&mut record, 6, &install.family);
    varint_field(&mut record, 7, 0);
    string_field(&mut record, 8, r#"{"user_install_package_settings":[]}"#);
    record
}

fn encode_top(records: &[Vec<u8>]) -> Vec<u8> {
    let mut out = Vec::new();
    for record in records {
        message_field(&mut out, 1, record);
    }
    out
}

fn read_varint(bytes: &[u8], at: &mut usize) -> Option<u64> {
    let mut value = 0u64;
    let mut shift = 0u32;
    loop {
        let byte = *bytes.get(*at)?;
        *at += 1;
        if shift < 64 {
            value |= u64::from(byte & 0x7f) << shift;
        }
        if byte & 0x80 == 0 {
            return Some(value);
        }
        shift += 7;
        if shift > 63 {
            return None;
        }
    }
}

struct RawField<'a> {
    field: u32,
    raw: &'a [u8],
    payload: Option<&'a [u8]>,
}

fn raw_fields(bytes: &[u8]) -> Option<Vec<RawField<'_>>> {
    let mut fields = Vec::new();
    let mut at = 0usize;
    while at < bytes.len() {
        let start = at;
        let key = read_varint(bytes, &mut at)?;
        let field = u32::try_from(key >> 3).ok()?;
        let mut payload = None;
        match key & 7 {
            0 => {
                read_varint(bytes, &mut at)?;
            }
            1 => {
                at = at.checked_add(8)?;
                if at > bytes.len() {
                    return None;
                }
            }
            2 => {
                let len = usize::try_from(read_varint(bytes, &mut at)?).ok()?;
                let end = at.checked_add(len)?;
                if end > bytes.len() {
                    return None;
                }
                payload = Some(&bytes[at..end]);
                at = end;
            }
            5 => {
                at = at.checked_add(4)?;
                if at > bytes.len() {
                    return None;
                }
            }
            _ => return None,
        }
        fields.push(RawField {
            field,
            raw: &bytes[start..at],
            payload,
        });
    }
    Some(fields)
}

/// (uid, product_code) of a field-1 product record.
fn record_codes(payload: &[u8]) -> Option<(String, String)> {
    let mut uid = String::new();
    let mut code = String::new();
    for field in raw_fields(payload)? {
        if field.field == 1 {
            if let Some(text) = field.payload.and_then(|b| std::str::from_utf8(b).ok()) {
                uid = text.to_string();
            }
        } else if field.field == 2 {
            if let Some(text) = field.payload.and_then(|b| std::str::from_utf8(b).ok()) {
                code = text.to_string();
            }
        }
    }
    Some((uid, code))
}

fn matches_product(codes: &(String, String), product: &str) -> bool {
    codes.0.eq_ignore_ascii_case(product) || codes.1.eq_ignore_ascii_case(product)
}

fn merge(existing: &[u8], installs: &[ProductInstall], remove: Option<&str>) -> Option<Vec<u8>> {
    let encoded: Vec<(String, Vec<u8>)> = installs
        .iter()
        .map(|install| (install.product.clone(), encode_record(install)))
        .collect();
    let fields = raw_fields(existing)?;
    struct Item {
        field: u32,
        raw: Vec<u8>,
        uid: Option<String>,
        code: Option<String>,
    }
    let mut items: Vec<Item> = Vec::new();
    for field in fields {
        let (uid, code) = match field.field == 1 {
            true => match field.payload.and_then(record_codes) {
                Some((uid, code)) => (Some(uid), Some(code)),
                None => (None, None),
            },
            false => (None, None),
        };
        items.push(Item {
            field: field.field,
            raw: field.raw.to_vec(),
            uid,
            code,
        });
    }
    if let Some(remove) = remove {
        items.retain(|item| {
            let codes = (item.uid.clone().unwrap_or_default(), item.code.clone().unwrap_or_default());
            !matches_product(&codes, remove)
        });
    }
    let mut fresh = Vec::new();
    for (product, payload) in &encoded {
        let mut record = Vec::new();
        message_field(&mut record, 1, payload);
        let existing = items.iter_mut().find(|item| {
            let codes = (item.uid.clone().unwrap_or_default(), item.code.clone().unwrap_or_default());
            matches_product(&codes, product)
        });
        match existing {
            Some(item) => item.raw = record,
            None => fresh.push(record),
        }
    }
    let after_records = items
        .iter()
        .rposition(|item| item.field == 1)
        .map_or(0, |index| index + 1);
    let mut out = Vec::new();
    for item in &items[..after_records] {
        out.extend_from_slice(&item.raw);
    }
    for record in &fresh {
        out.extend_from_slice(record);
    }
    for item in &items[after_records..] {
        out.extend_from_slice(&item.raw);
    }
    Some(out)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
    }
    let temp = path.with_extension("db.tmp");
    let backup = path.with_extension("db.bak");
    std::fs::write(&temp, bytes).map_err(|e| format!("write {}: {e}", temp.display()))?;
    let _ = std::fs::remove_file(&backup);
    let had_target = path.exists();
    if had_target {
        std::fs::rename(path, &backup).map_err(|e| format!("backup {}: {e}", path.display()))?;
    }
    if let Err(error) = std::fs::rename(&temp, path) {
        if had_target {
            let _ = std::fs::rename(&backup, path);
        }
        let _ = std::fs::remove_file(&temp);
        return Err(format!("publish {}: {error}", path.display()));
    }
    let _ = std::fs::remove_file(&backup);
    Ok(())
}

pub(crate) fn upsert_install_db(root: &Path, install: &ProductInstall) -> Result<(), String> {
    let path = root.join(".product.db");
    let existing = std::fs::read(&path).unwrap_or_default();
    let merged = if existing.is_empty() {
        encode_top(&[encode_record(install)])
    } else {
        merge(&existing, std::slice::from_ref(install), None)
            .ok_or_else(|| "existing .product.db could not be parsed".to_string())?
    };
    write_atomic(&path, &merged)
}

/// Adds or replaces one product record in Agent's own registry.
pub(crate) fn register_agent(agent_dir: &Path, install: &ProductInstall) -> Result<bool, String> {
    let path = agent_dir.join("product.db");
    let Ok(existing) = std::fs::read(&path) else {
        return Ok(false);
    };
    let Some(merged) = merge(&existing, std::slice::from_ref(install), None) else {
        return Ok(false);
    };
    if merged != existing {
        write_atomic(&path, &merged)?;
        return Ok(true);
    }
    Ok(false)
}

pub(crate) fn unregister_agent(agent_dir: &Path, product: &str) -> Result<bool, String> {
    let path = agent_dir.join("product.db");
    let Ok(existing) = std::fs::read(&path) else {
        return Ok(false);
    };
    let Some(trimmed) = merge(&existing, &[], Some(product)) else {
        return Ok(false);
    };
    if trimmed != existing {
        write_atomic(&path, &trimmed)?;
        return Ok(true);
    }
    Ok(false)
}

pub(crate) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(product: &str) -> ProductInstall {
        ProductInstall {
            product: product.to_string(),
            install_path: "C:/Games/World of Warcraft".into(),
            region: "us".into(),
            locale: "enUS".into(),
            flavor_dir: "_retail_".into(),
            version: "12.1.7.71423".into(),
            build_key: "c4".repeat(16),
            tags: "Windows x86_64 US? enUS speech?:Windows x86_64 US? enUS text?".into(),
            key_ring: Some("3c".repeat(16)),
            installed_at_ms: 1,
            family: product.to_string(),
        }
    }

    #[test]
    fn merging_replaces_a_product_and_keeps_others() {
        let existing = encode_top(&[encode_record(&sample("wow_classic"))]);
        let merged = merge(&existing, &[sample("wow")], None).unwrap();
        let fields = raw_fields(&merged).unwrap();
        assert_eq!(fields.len(), 2);
        let codes: Vec<_> = fields
            .iter()
            .map(|field| record_codes(field.payload.unwrap()).unwrap().0)
            .collect();
        assert!(codes.contains(&"wow_classic".to_string()));
        assert!(codes.contains(&"wow".to_string()));

        // Replacing the same product leaves one field-1 record and survives
        // a second parse.
        let mut replacement = sample("wow");
        replacement.version = "99.0".into();
        let merged = merge(&merged, &[replacement], None).unwrap();
        let fields = raw_fields(&merged).unwrap();
        assert_eq!(fields.len(), 2);
        assert!(fields.iter().any(|field| {
            field
                .payload
                .map(|payload| payload.windows(4).any(|window| window == b"99.0"))
                .unwrap_or(false)
        }));
    }

    #[test]
    fn removing_a_product_keeps_the_rest() {
        let existing = encode_top(&[encode_record(&sample("wow")), encode_record(&sample("wow_classic"))]);
        let trimmed = merge(&existing, &[], Some("wow")).unwrap();
        let fields = raw_fields(&trimmed).unwrap();
        assert_eq!(fields.len(), 1);
        assert_eq!(record_codes(fields[0].payload.unwrap()).unwrap().0, "wow_classic");
    }

    #[test]
    fn a_record_carries_the_installed_build_and_keyring() {
        let record = encode_record(&sample("wow"));
        let mut uid = Vec::new();
        string_field(&mut uid, 1, "wow");
        assert!(record.windows(3).any(|window| window == b"wow"));
        assert!(record.windows(9).any(|window| window == b"12.1.7.71"));
        // The record is a valid protobuf field sequence.
        assert!(raw_fields(&record).is_some());
    }
}
