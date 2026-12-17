//! Rockstar Social Club achievements.
//!
//! `scapi.rockstargames.com/achievements/awardedAchievements` returns the
//! awarded achievement identifiers and dates for one title; it does not return
//! names, descriptions, icons or the total count. An optional local catalogue
//! (`rockstar_achievements.json` in the launcher data folder, keyed by the
//! Social Club achievement title id) supplies definitions. Without it the page
//! still shows the earned identifiers honestly, without inventing names.
//!
//! The endpoint also returns progress-only entries with `achieved: false`; they
//! are filtered out, matching the fix carried by the maintained Galaxy plugin.

use std::collections::HashSet;
use std::path::PathBuf;

use serde::Deserialize;

use crate::legendary::models::{AchievementItem, GameAchievementsResponse};

use super::rockstar;
use super::rockstar_vault;

const AWARDED_URL: &str = "https://scapi.rockstargames.com/achievements/awardedAchievements";

#[derive(Debug, Clone, Deserialize)]
struct Definition {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    icon: String,
    #[serde(default)]
    hidden: bool,
}

fn catalog_path() -> PathBuf {
    super::accounts::data_dir().join("rockstar_achievements.json")
}

fn load_catalog(achievement_id: &str) -> Vec<Definition> {
    let Ok(text) = std::fs::read_to_string(catalog_path()) else {
        return Vec::new();
    };
    let Ok(root) = serde_json::from_str::<serde_json::Value>(&text) else {
        return Vec::new();
    };
    let Some(rows) = root.get(achievement_id).and_then(|value| value.as_array()) else {
        return Vec::new();
    };
    rows.iter()
        .filter_map(|row| serde_json::from_value::<Definition>(row.clone()).ok())
        .collect()
}

/// One awarded entry parsed from the SCAPI JSON.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Awarded {
    pub id: String,
    /// `None` for progress-only rows that are explicitly `achieved: false`.
    pub date: Option<String>,
}

pub(crate) fn parse_awarded(value: &serde_json::Value) -> Vec<Awarded> {
    let Some(map) = value.get("awardedAchievements").and_then(|v| v.as_object()) else {
        return Vec::new();
    };
    let mut out: Vec<Awarded> = map
        .iter()
        .filter_map(|(id, entry)| {
            if entry.get("achieved").and_then(|v| v.as_bool()) == Some(false) {
                return None;
            }
            let raw_date = entry
                .get("dateAchieved")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let date = if raw_date.is_empty() {
                String::new()
            } else {
                raw_date.replace(' ', "T")
            };
            Some(Awarded {
                id: id.trim().to_string(),
                date: (!date.is_empty()).then_some(date),
            })
        })
        .collect();
    out.sort_by(|a, b| {
        a.id.parse::<u64>()
            .unwrap_or(u64::MAX)
            .cmp(&b.id.parse::<u64>().unwrap_or(u64::MAX))
            .then_with(|| a.id.cmp(&b.id))
    });
    out
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(rockstar::USER_AGENT)
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())
}

pub(crate) async fn achievements_for(id: &str, title: &str) -> GameAchievementsResponse {
    let Some(achievement_id) = rockstar::achievement_id_for(id, title) else {
        return GameAchievementsResponse::default();
    };
    let Some(tokens) = rockstar_vault::load() else {
        return GameAchievementsResponse::default();
    };
    if tokens.sc_bearer.is_empty() {
        return GameAchievementsResponse::default();
    }
    let mut url = match url::Url::parse(AWARDED_URL) {
        Ok(url) => url,
        Err(_) => return GameAchievementsResponse::default(),
    };
    url.query_pairs_mut()
        .append_pair("title", achievement_id)
        .append_pair("platform", "pc")
        .append_pair("rockstarId", &tokens.rockstar_id);
    let Ok(client) = client() else {
        return GameAchievementsResponse::default();
    };
    let response = client
        .get(url)
        .header("Authorization", format!("Bearer {}", tokens.sc_bearer))
        .header("Accept", "application/json")
        .header("X-Requested-With", "XMLHttpRequest")
        .header("Referer", "https://socialclub.rockstargames.com/")
        .send()
        .await;
    let Ok(response) = response else {
        return GameAchievementsResponse::default();
    };
    if !response.status().is_success() {
        return GameAchievementsResponse::default();
    }
    let Ok(value) = response.json::<serde_json::Value>().await else {
        return GameAchievementsResponse::default();
    };
    let awarded = parse_awarded(&value);
    let awarded_map: std::collections::HashMap<String, Option<String>> = awarded
        .into_iter()
        .map(|row| (row.id, row.date))
        .collect();
    let catalog = load_catalog(achievement_id);
    let mut items = Vec::new();
    if catalog.is_empty() {
        for (id, date) in &awarded_map {
            items.push(AchievementItem {
                name: id.clone(),
                display_name: format!("Achievement {id}"),
                description: String::new(),
                unlocked: true,
                unlock_date: date.clone(),
                ..Default::default()
            });
        }
    } else {
        let known: HashSet<&str> = catalog.iter().map(|definition| definition.id.as_str()).collect();
        for definition in &catalog {
            let unlocked = awarded_map.contains_key(&definition.id);
            let unlock_date = awarded_map.get(&definition.id).cloned().flatten();
            let icon = definition.icon.clone();
            items.push(AchievementItem {
                name: definition.id.clone(),
                display_name: if definition.name.is_empty() {
                    format!("Achievement {}", definition.id)
                } else {
                    definition.name.clone()
                },
                description: definition.description.clone(),
                unlocked,
                unlock_date,
                icon_link: icon.clone(),
                icon_unlocked: icon.clone(),
                icon_locked: icon,
                hidden: definition.hidden,
                ..Default::default()
            });
        }
        // Keep awarded entries the local catalogue has not learned yet.
        for (id, date) in &awarded_map {
            if known.contains(id.as_str()) {
                continue;
            }
            items.push(AchievementItem {
                name: id.clone(),
                display_name: format!("Achievement {id}"),
                description: String::new(),
                unlocked: true,
                unlock_date: date.clone(),
                ..Default::default()
            });
        }
    }
    let unlocked_count = items.iter().filter(|item| item.unlocked).count() as u32;
    let mut data = GameAchievementsResponse {
        total_achievements: items.len() as u32,
        user_unlocked: unlocked_count,
        achievements: items,
        supported: Some(true),
        progress_known: Some(true),
        ..Default::default()
    };
    if !catalog.is_empty() {
        data.consolidate();
    }
    data
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_only_entries_are_not_counted_as_unlocked() {
        let value: serde_json::Value = serde_json::from_str(
            r#"{"awardedAchievements":{
                "1":{"achieved":true,"dateAchieved":"2026-01-02 03:04:05"},
                "2":{"achieved":false,"dateAchieved":"2026-01-03 00:00:00"},
                "3":{"dateAchieved":"2026-01-04 00:00:00"}
            }}"#,
        )
        .unwrap();
        let rows = parse_awarded(&value);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].id, "1");
        assert_eq!(rows[0].date.as_deref(), Some("2026-01-02T03:04:05"));
        assert_eq!(rows[1].id, "3");
    }

    #[test]
    fn empty_or_malformed_answers_are_safe() {
        assert!(parse_awarded(&serde_json::json!({})).is_empty());
        assert!(parse_awarded(&serde_json::json!({"awardedAchievements": "nope"})).is_empty());
    }
}
