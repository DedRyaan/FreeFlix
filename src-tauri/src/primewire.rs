use std::time::Duration;

use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};

use crate::cache::AppCaches;
use crate::error::{AppError, AppResult};

const PRIMEWIRE_MIRRORS: &[&str] = &[
    "https://primewire.mov",
    "https://primewire.tf",
    "https://primewire.li",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrimeWireItem {
    pub s_id: u64,
    pub media_type: String,
    pub title: String,
    pub year: Option<String>,
    pub slug: String,
    pub poster_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrimeWireServer {
    pub name: String,
    pub quality: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrimeWireDetails {
    pub s_id: u64,
    pub media_type: String,
    pub title: String,
    pub description: String,
    pub release_date: Option<String>,
    pub backdrop_url: Option<String>,
    pub poster_url: Option<String>,
    pub servers: Vec<PrimeWireServer>,
    pub embed_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrimeWireCatalog {
    pub movies: Vec<PrimeWireItem>,
    pub tv_shows: Vec<PrimeWireItem>,
}

#[derive(Clone)]
pub struct PrimeWireClient {
    http: Client,
    caches: AppCaches,
}

impl PrimeWireClient {
    pub fn new(http: Client, caches: AppCaches) -> Self {
        Self { http, caches }
    }

    pub async fn get_catalog(&self) -> AppResult<PrimeWireCatalog> {
        let mut last_err = AppError::NotFound("Could not load PrimeWire catalog".into());
        for base in PRIMEWIRE_MIRRORS {
            match self.get_catalog_from_base(base).await {
                Ok(cat) => return Ok(cat),
                Err(err) => {
                    tracing::debug!("PrimeWire catalog mirror {base} failed: {err}");
                    last_err = err;
                }
            }
        }
        Err(last_err)
    }

    pub async fn get_catalog_from_base(&self, base_url: &str) -> AppResult<PrimeWireCatalog> {
        let cache_key = format!("primewire:catalog:{base_url}");
        if let Some(cached) = self.caches.tmdb.get(&cache_key).await {
            if let Ok(cat) = serde_json::from_value::<PrimeWireCatalog>(cached) {
                return Ok(cat);
            }
        }

        let movies_url = format!("{base_url}/movies");
        let tv_url = format!("{base_url}/tv");

        let (movies_res, tv_res) = tokio::join!(
            self.http.get(&movies_url).timeout(Duration::from_secs(10)).send(),
            self.http.get(&tv_url).timeout(Duration::from_secs(10)).send(),
        );

        let movies_html = match movies_res {
            Ok(r) if r.status().is_success() => r.text().await.unwrap_or_default(),
            _ => String::new(),
        };
        let tv_html = match tv_res {
            Ok(r) if r.status().is_success() => r.text().await.unwrap_or_default(),
            _ => String::new(),
        };

        let movies = parse_catalog_html(&movies_html, base_url, "movie");
        let tv_shows = parse_catalog_html(&tv_html, base_url, "tv");

        if movies.is_empty() && tv_shows.is_empty() {
            return Err(AppError::NotFound(
                "Could not load PrimeWire catalog".into(),
            ));
        }

        let catalog = PrimeWireCatalog { movies, tv_shows };
        if let Ok(val) = serde_json::to_value(&catalog) {
            self.caches.tmdb.insert(cache_key, val).await;
        }
        Ok(catalog)
    }

    pub async fn get_details(&self, s_id: u64, media_type: &str) -> AppResult<PrimeWireDetails> {
        let mut last_err = AppError::NotFound(format!("PrimeWire item {s_id} unavailable"));
        for base in PRIMEWIRE_MIRRORS {
            match self.get_details_from_base(base, s_id, media_type).await {
                Ok(details) => return Ok(details),
                Err(err) => {
                    tracing::debug!("PrimeWire details mirror {base} failed: {err}");
                    last_err = err;
                }
            }
        }
        Err(last_err)
    }

    pub async fn get_details_from_base(
        &self,
        base_url: &str,
        s_id: u64,
        media_type: &str,
    ) -> AppResult<PrimeWireDetails> {
        let mt = if media_type == "tv" { "tv" } else { "movie" };
        let cache_key = format!("primewire:info:{base_url}:{mt}:{s_id}");
        if let Some(cached) = self.caches.tmdb.get(&cache_key).await {
            if let Ok(details) = serde_json::from_value::<PrimeWireDetails>(cached) {
                return Ok(details);
            }
        }

        let api_url = format!("{base_url}/api/v1/s?s_id={s_id}&type={mt}");
        let resp = self
            .http
            .get(&api_url)
            .timeout(Duration::from_secs(8))
            .send()
            .await?;

        if !resp.status().is_success() {
            return Err(AppError::NotFound(format!(
                "PrimeWire item {s_id} unavailable (HTTP {})",
                resp.status().as_u16()
            )));
        }

        let json: serde_json::Value = resp.json().await?;
        let info = json.get("info").cloned().unwrap_or(serde_json::Value::Null);

        let title = info
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("Untitled")
            .to_string();
        let description = info
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let release_date = info
            .get("release_date")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let backdrop_url = info
            .get("tmdb_backdrop")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let poster_url = info
            .get("tmdb_image")
            .and_then(|v| v.as_str())
            .map(|p| {
                if p.starts_with("http") {
                    p.to_string()
                } else {
                    format!("https://image.tmdb.org/t/p/w500{p}")
                }
            });

        let servers = json
            .get("servers")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|s| {
                        Some(PrimeWireServer {
                            name: s.get("name")?.as_str()?.to_string(),
                            quality: s
                                .get("quality")
                                .and_then(|v| v.as_str())
                                .map(str::to_string),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

        let embed_url = format!("{base_url}/embed/{mt}?s_id={s_id}");

        let details = PrimeWireDetails {
            s_id,
            media_type: mt.to_string(),
            title,
            description,
            release_date,
            backdrop_url,
            poster_url,
            servers,
            embed_url,
        };

        if let Ok(val) = serde_json::to_value(&details) {
            self.caches.tmdb.insert(cache_key, val).await;
        }
        Ok(details)
    }

    pub async fn find_by_title(&self, title: &str, media_type: &str) -> Option<PrimeWireItem> {
        let norm_target = normalize_title(title);
        if norm_target.is_empty() {
            return None;
        }
        let catalog = self.get_catalog().await.ok()?;
        let list = if media_type == "tv" {
            &catalog.tv_shows
        } else {
            &catalog.movies
        };
        list.iter()
            .find(|item| normalize_title(&item.title) == norm_target)
            .cloned()
    }
}

fn normalize_title(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric() || c.is_ascii_whitespace())
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

pub fn parse_catalog_html(html: &str, base_url: &str, expected_type: &str) -> Vec<PrimeWireItem> {
    let re = Regex::new(
        r#"(?s)<a[^>]+href="(/(movie|tv)/(\d+)-([^"]+))"[^>]*title="([^"]+)"[\s\S]{0,450}?<img[^>]+src="([^"]+)""#,
    )
    .unwrap();

    let year_re = Regex::new(r"\((\d{4})\)\s*$").unwrap();
    let mut items = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for cap in re.captures_iter(html) {
        let media_type = &cap[2];
        if media_type != expected_type {
            continue;
        }
        let Ok(s_id) = cap[3].parse::<u64>() else {
            continue;
        };
        if !seen.insert(s_id) {
            continue;
        }

        let slug = cap[4].to_string();
        let raw_title = html_unescape(&cap[5]);
        let year = year_re
            .captures(&raw_title)
            .map(|y| y[1].to_string());
        let title = year_re.replace(&raw_title, "").trim().to_string();

        let raw_img = &cap[6];
        let poster_url = if raw_img.starts_with("http") {
            Some(raw_img.to_string())
        } else if raw_img.starts_with('/') {
            Some(format!("{base_url}{raw_img}"))
        } else {
            None
        };

        items.push(PrimeWireItem {
            s_id,
            media_type: media_type.to_string(),
            title,
            year,
            slug,
            poster_url,
        });
    }

    items
}

fn html_unescape(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&#39;", "'")
        .replace("&quot;", "\"")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::get;
    use axum::Router;

    #[test]
    fn parses_primewire_catalog_cards_cleanly() {
        let html = r#"
        <div class="index_item">
          <a href="/movie/1563864-focker-in-law" title="Focker In-Law (2026)">
            <img src="/poster/small/1563864-focker-in-law-glo7f.jpg" />
          </a>
        </div>
        <div class="index_item">
          <a href="/movie/1563864-focker-in-law" title="Focker In-Law (2026)">
            <img src="/poster/small/1563864-focker-in-law-glo7f.jpg" />
          </a>
        </div>
        "#;

        let items = parse_catalog_html(html, "https://primewire.mov", "movie");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].s_id, 1563864);
        assert_eq!(items[0].title, "Focker In-Law");
        assert_eq!(items[0].year.as_deref(), Some("2026"));
        assert_eq!(
            items[0].poster_url.as_deref(),
            Some("https://primewire.mov/poster/small/1563864-focker-in-law-glo7f.jpg")
        );
    }

    #[tokio::test]
    async fn fetches_primewire_details_and_servers() {
        let mock = Router::new().route(
            "/api/v1/s",
            get(|| async {
                r#"{"info":{"title":"Focker In-Law","description":"Comedy sequel","release_date":"2026-11-21","tmdb_backdrop":"https://image.tmdb.org/t/p/w1280/abc.jpg","tmdb_image":"/xyz.jpg"},"servers":[{"name":"PrimeVid B","quality":"1080p"},{"name":"Filemoon"}]}"#
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });

        let client = PrimeWireClient::new(Client::new(), AppCaches::new());
        let details = client
            .get_details_from_base(&format!("http://127.0.0.1:{port}"), 1563864, "movie")
            .await
            .unwrap();

        assert_eq!(details.title, "Focker In-Law");
        assert_eq!(details.servers.len(), 2);
        assert_eq!(details.servers[0].name, "PrimeVid B");
        assert_eq!(details.servers[0].quality.as_deref(), Some("1080p"));
    }
}
