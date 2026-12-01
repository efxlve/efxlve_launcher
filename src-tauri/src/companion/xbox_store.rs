//! Xbox Store products the account owns without an install.
//!
//! The package registration only knows installed games and the Xbox title
//! history only knows titles that were played. A purchase made elsewhere
//! (Battle.net cross-buy, the Store's web page) is in neither list, so the
//! library would stay empty until the player installs it. The Store app keeps
//! the account's entitlements in a local cache, and the public display
//! catalog answers the title, the art and whether the product has a Windows
//! package.

use std::collections::HashMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use super::accounts;

const CATALOG_URL: &str = "https://displaycatalog.mp.microsoft.com/v7.0/products";
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
/// One catalog request per unresolved product. The first refresh fills the
/// whole owned list; later runs ask for nothing.
const MAX_FETCH: usize = 40;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct StoreGame {
    /// Store product id: the library row id and the PDP link key.
    pub id: String,
    pub name: String,
    pub cover: String,
    pub hero: String,
    /// Package family name of the Windows package; the id the installed scan
    /// and the title history use once the game lands on this PC.
    pub pfn: String,
}

fn cache_path() -> PathBuf {
    accounts::data_dir().join("companion_xbox_store_games.json")
}

/// The rows solved by the last refresh; empty until one has run.
pub(crate) fn cached() -> Vec<StoreGame> {
    let Ok(text) = std::fs::read_to_string(cache_path()) else {
        return Vec::new();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn save(games: &[StoreGame]) {
    let path = cache_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string(games) {
        let _ = std::fs::write(path, text);
    }
}

/// Resolves the owned Store products the cache does not cover yet. A product
/// without a Windows package (an Xbox console SKU) is skipped: the library is
/// this PC, and the Store page could not install it here.
pub(crate) async fn refresh() -> Result<usize, String> {
    let ids = super::xbox_entitlements::owned_game_ids();
    if ids.is_empty() {
        // No readable Store cache: keep what the last run resolved.
        return Ok(0);
    }
    let mut known: HashMap<String, StoreGame> =
        cached().into_iter().map(|game| (game.id.clone(), game)).collect();
    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|e| e.to_string())?;
    let mut fetched = 0usize;
    for id in &ids {
        if known.contains_key(id) {
            continue;
        }
        if fetched >= MAX_FETCH {
            break;
        }
        fetched += 1;
        let url = format!("{CATALOG_URL}/{id}?market=US&languages=en-US&fieldsTemplate=Details");
        let response = match client.get(url).send().await {
            Ok(response) => response,
            // Offline: stop after the first failure instead of waiting out a
            // timeout for every owned product.
            Err(_) => break,
        };
        if !response.status().is_success() {
            continue;
        }
        let Ok(text) = response.text().await else { continue };
        if let Some(game) = parse_catalog(&text, id) {
            known.insert(id.clone(), game);
        }
    }
    let owned: Vec<StoreGame> = ids.iter().filter_map(|id| known.remove(id)).collect();
    save(&owned);
    Ok(owned.len())
}

fn parse_catalog(text: &str, id: &str) -> Option<StoreGame> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    let product = value.get("Product")?;
    let localized = product
        .get("LocalizedProperties")
        .and_then(|value| value.as_array())
        .and_then(|rows| rows.first())?;
    let title = text_of(localized, "ProductTitle");
    if title.is_empty() {
        return None;
    }
    // A console SKU has no `Windows.Desktop` package; listing it would offer
    // an install this PC cannot satisfy. The value tree is walked by hand:
    // the catalog mixes SKU shapes, and one unknown variant must not hide the
    // whole product.
    let pfn = windows_pfn(product)?;
    let images = localized
        .get("Images")
        .and_then(|value| value.as_array())
        .map(Vec::as_slice)
        .unwrap_or_default();
    Some(StoreGame {
        id: id.to_string(),
        name: title,
        cover: pick_image(images, &["Poster", "BoxArt", "Tile", "Logo"]),
        hero: pick_image(
            images,
            &["SuperHeroArt", "Hero", "Background", "BrandedKeyArt", "TitledHeroArt"],
        ),
        pfn,
    })
}

fn text_of(row: &serde_json::Value, key: &str) -> String {
    row.get(key)
        .and_then(|value| value.as_str())
        .unwrap_or_default()
        .trim()
        .to_string()
}

fn windows_pfn(product: &serde_json::Value) -> Option<String> {
    let skus = product.get("DisplaySkuAvailabilities")?.as_array()?;
    for sku in skus {
        let Some(packages) = sku
            .get("Sku")
            .and_then(|sku| sku.get("Properties"))
            .and_then(|properties| properties.get("Packages"))
            .and_then(|value| value.as_array())
        else {
            continue;
        };
        for package in packages {
            let pfn = package
                .get("PackageFamilyName")
                .and_then(|value| value.as_str())
                .unwrap_or_default()
                .trim();
            let windows = package
                .get("PlatformDependencies")
                .and_then(|value| value.as_array())
                .is_some_and(|rows| {
                    rows.iter().any(|row| {
                        row.get("PlatformName")
                            .and_then(|value| value.as_str())
                            .is_some_and(|name| name.eq_ignore_ascii_case("Windows.Desktop"))
                    })
                });
            if windows && !pfn.is_empty() {
                return Some(pfn.to_string());
            }
        }
    }
    None
}

/// Largest image of the first purpose the catalog carries. Portrait art comes
/// first: a card cover is portrait, not a wide banner.
fn pick_image(images: &[serde_json::Value], purposes: &[&str]) -> String {
    for purpose in purposes {
        let best = images
            .iter()
            .filter(|image| image.get("ImagePurpose").and_then(|value| value.as_str()) == Some(*purpose))
            .filter_map(|image| {
                let uri = image.get("Uri").and_then(|value| value.as_str())?;
                if uri.is_empty() {
                    return None;
                }
                let width = image.get("Width").and_then(|value| value.as_u64()).unwrap_or(0);
                let height = image.get("Height").and_then(|value| value.as_u64()).unwrap_or(0);
                Some((width * height, uri))
            })
            .max_by_key(|(area, _)| *area);
        if let Some((_, uri)) = best {
            return image_url(uri);
        }
    }
    String::new()
}

fn image_url(uri: &str) -> String {
    match uri.strip_prefix("//") {
        Some(rest) => format!("https://{rest}"),
        None => uri.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn catalog(title: &str, packages: &str) -> String {
        format!(
            r#"{{"Product":{{"LocalizedProperties":[{{"ProductTitle":"{title}","Images":[
                {{"ImagePurpose":"Logo","Width":1080,"Height":1080,"Uri":"//store-images.example/logo"}},
                {{"ImagePurpose":"Poster","Width":720,"Height":1080,"Uri":"//store-images.example/poster"}}
            ]}}],"DisplaySkuAvailabilities":[{{"Sku":{{"Properties":{{"Packages":[{packages}]}}}}}}]}}}}"#
        )
    }

    #[test]
    fn a_windows_product_becomes_a_row_with_its_art() {
        let text = catalog(
            "The Outer Worlds 2",
            r#"{"PackageFamilyName":"Microsoft.OE-Arkansas_8wekyb3d8bbwe","PlatformDependencies":[{"PlatformName":"Windows.Desktop"}]}"#,
        );
        let game = parse_catalog(&text, "9P8RMKXRML7D").unwrap();
        assert_eq!(game.name, "The Outer Worlds 2");
        assert_eq!(game.pfn, "Microsoft.OE-Arkansas_8wekyb3d8bbwe");
        assert_eq!(game.cover, "https://store-images.example/poster");
        assert_eq!(game.id, "9P8RMKXRML7D");
    }

    #[test]
    fn a_catalog_with_an_unknown_sku_shape_still_answers() {
        // Real catalogs mix SKU shapes; a null entry must not hide the product.
        let text = r#"{"Product":{"LocalizedProperties":[{"ProductTitle":"Avowed","Images":[]}],
            "DisplaySkuAvailabilities":[null,{"Sku":null},
            {"Sku":{"Properties":{"Packages":[{"PackageFamilyName":"Microsoft.Avowed_8wekyb3d8bbwe",
            "PlatformDependencies":[{"PlatformName":"Windows.Desktop"}]}]}}}]}}"#;
        let game = parse_catalog(text, "9P8RMKXRML7D").unwrap();
        assert_eq!(game.name, "Avowed");
    }

    #[test]
    fn a_console_only_product_is_skipped() {
        let text = catalog(
            "Grand Theft Auto IV",
            r#"{"PackageFamilyName":"","PlatformDependencies":[{"PlatformName":"Windows.Xbox"}]}"#,
        );
        assert!(parse_catalog(&text, "BRQ2SCZCTXF2").is_none());
        let empty = catalog("Battlefront", "");
        assert!(parse_catalog(&empty, "9N4HXL0QZ5TZ").is_none());
    }

    #[test]
    fn an_unreachable_product_is_not_a_row() {
        assert!(parse_catalog("{}", "9P8RMKXRML7D").is_none());
        assert!(parse_catalog("not json", "9P8RMKXRML7D").is_none());
    }
}
