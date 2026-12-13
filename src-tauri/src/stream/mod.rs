use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use futures_util::future::join_all;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::adblock::is_blocked_url;
use crate::cache::AppCaches;
use crate::db::Database;
use crate::proxy::ProxyState;

const DEFAULT_PRIMEWIRE_DOMAIN: &str = "https://primewire.mov";
const DEFAULT_VIDFAST_DOMAIN: &str = "https://vidfast.pro";
const DEFAULT_VIDSRC_DOMAIN: &str = "https://vidsrc.sh";
const DEFAULT_VIDCORE_DOMAIN: &str = "https://vidcore.org";
const DEFAULT_VIDLINK_DOMAIN: &str = "https://vidlink.pro";

const PRIMEWIRE_MIRRORS: &[&str] = &[
    "https://primewire.mov",
    "https://primewire.tf",
    "https://primewire.li",
];
const VIDFAST_MIRRORS: &[&str] = &[
    "https://vidfast.pro",
    "https://vidfast.in",
    "https://vidfast.net",
];
const VIDLINK_MIRRORS: &[&str] = &[
    "https://vidlink.pro",
    "https://vidlink.cc",
];
const VIDSRC_MIRRORS: &[&str] = &[
    "https://vidsrc.sh",
    "https://vidsrc.cc",
    "https://vidsrc.xyz",
    "https://vidsrc.me",
];
const VIDCORE_MIRRORS: &[&str] = &[
    "https://vidcore.org",
    "https://vidcore.net",
];

#[derive(Debug, Error)]
pub enum ProviderError {
    #[error("Provider '{0}' is not configured")]
    NotConfigured(String),

    #[error("Network error: {0}")]
    Network(#[from] reqwest::Error),

    #[error("No streams found for requested title")]
    NotFound,

    #[error("Provider error: {0}")]
    Other(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleTrack {
    pub url: String,
    pub proxied_url: String,
    pub lang: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamSource {
    pub url: String,
    pub proxied_url: String,
    #[serde(default)]
    pub tunnel_url: String,
    pub quality: String,
    pub is_hls: bool,
    /// "hls" | "mp4" | "embed"
    pub source_type: String,
    pub headers: HashMap<String, String>,
    pub subtitles: Vec<SubtitleTrack>,
    pub provider_name: String,
    pub latency_ms: u64,
    pub score: i32,
}

#[async_trait]
pub trait StreamProvider: Send + Sync {
    fn name(&self) -> &str;
    async fn resolve_movie(&self, tmdb_id: u64) -> Result<Vec<StreamSource>, ProviderError>;
    async fn resolve_tv(
        &self,
        tmdb_id: u64,
        season: u32,
        episode: u32,
    ) -> Result<Vec<StreamSource>, ProviderError>;
}

fn is_soft_error_body(status: u16, body: &str) -> bool {
    if status >= 400 {
        return true;
    }
    if body.trim().is_empty() {
        return true;
    }
    let lower = body.to_ascii_lowercase();
    // Detect soft-404 / error pages / unavailable stream pages
    (body.len() < 4096
        && (lower.contains("media not found")
            || lower.contains("not_found")
            || lower.contains("video not found")
            || lower.contains("404 not found")
            || lower.contains("page not found")
            || lower.contains("this media is unavailable")))
        || lower.contains("just a moment...")
        || lower.contains("cf-turnstile")
}

/// PrimeWire (PrimeSrc) provider backed by https://primewire.mov/
/// Queries `/api/v1/s?type=movie&tmdb={id}` or `/api/v1/s?type=tv&tmdb={id}&season={s}&episode={e}`
/// and opens `/embed/movie?tmdb={id}` or `/embed/tv?tmdb={id}&season={s}&episode={e}`.
pub struct PrimeWireProvider {
    http: Client,
    db: Database,
}

impl PrimeWireProvider {
    pub fn new(http: Client, db: Database) -> Self {
        Self { http, db }
    }

    fn candidate_domains(&self) -> Vec<String> {
        resolve_candidate_domains(&self.db, "primewire_domain", DEFAULT_PRIMEWIRE_DOMAIN, PRIMEWIRE_MIRRORS)
    }

    async fn query_api(
        &self,
        api_query: &str,
        embed_path: &str,
    ) -> Result<Vec<StreamSource>, ProviderError> {
        let mut last_err = ProviderError::NotFound;

        for base in self.candidate_domains() {
            let api_url = format!("{base}/api/v1/s?{api_query}");
            let start = Instant::now();

            let resp = match self.http.get(&api_url).timeout(Duration::from_secs(6)).send().await {
                Ok(r) => r,
                Err(e) => {
                    tracing::debug!("PrimeWire mirror {base} unreachable: {e}");
                    last_err = ProviderError::Network(e);
                    continue;
                }
            };

            let status = resp.status().as_u16();
            if status == 404 {
                return Err(ProviderError::NotFound);
            }
            if status == 403 || status == 451 || status >= 500 || !resp.status().is_success() {
                tracing::debug!("PrimeWire mirror {base} returned HTTP {status}, trying next mirror");
                last_err = ProviderError::Other(format!("PrimeWire HTTP {status}"));
                continue;
            }

            let json: serde_json::Value = match resp.json().await {
                Ok(j) => j,
                Err(e) => {
                    last_err = ProviderError::Network(e);
                    continue;
                }
            };
            let Some(servers) = json.get("servers").and_then(|v| v.as_array()) else {
                return Err(ProviderError::NotFound);
            };

            if servers.is_empty() {
                return Err(ProviderError::NotFound);
            }

            // Detect best reported quality from PrimeWire's server list
            let mut best_quality = "1080p".to_string();
            for s in servers {
                if let Some(q) = s.get("quality").and_then(|v| v.as_str()) {
                    let ql = q.to_ascii_lowercase();
                    if ql.contains("2160") || ql.contains("4k") {
                        best_quality = "2160p".into();
                        break;
                    } else if ql.contains("1080") {
                        best_quality = "1080p".into();
                    } else if ql.contains("720") && best_quality != "1080p" {
                        best_quality = "720p".into();
                    }
                }
            }

            let latency_ms = start.elapsed().as_millis() as u64;
            let embed_url = format!("{base}{embed_path}");

            return Ok(vec![StreamSource {
                url: embed_url.clone(),
                proxied_url: embed_url.clone(),
                tunnel_url: String::new(),
                quality: best_quality,
                is_hls: false,
                source_type: "embed".into(),
                headers: HashMap::new(),
                subtitles: vec![],
                provider_name: self.name().to_string(),
                latency_ms,
                score: 0,
            }]);
        }

        Err(last_err)
    }
}

#[async_trait]
impl StreamProvider for PrimeWireProvider {
    fn name(&self) -> &str {
        "PrimeWire"
    }

    async fn resolve_movie(&self, tmdb_id: u64) -> Result<Vec<StreamSource>, ProviderError> {
        self.query_api(
            &format!("type=movie&tmdb={tmdb_id}"),
            &format!("/embed/movie?tmdb={tmdb_id}"),
        )
        .await
    }

    async fn resolve_tv(
        &self,
        tmdb_id: u64,
        season: u32,
        episode: u32,
    ) -> Result<Vec<StreamSource>, ProviderError> {
        self.query_api(
            &format!("type=tv&tmdb={tmdb_id}&season={season}&episode={episode}"),
            &format!("/embed/tv?tmdb={tmdb_id}&season={season}&episode={episode}"),
        )
        .await
    }
}

/// VidFast provider backed by https://vidfast.pro/
pub struct VidFastProvider {
    http: Client,
    db: Database,
}

impl VidFastProvider {
    pub fn new(http: Client, db: Database) -> Self {
        Self { http, db }
    }

    fn candidate_domains(&self) -> Vec<String> {
        resolve_candidate_domains(&self.db, "vidfast_domain", DEFAULT_VIDFAST_DOMAIN, VIDFAST_MIRRORS)
    }

    async fn check_embed(&self, embed_path: &str) -> Result<Vec<StreamSource>, ProviderError> {
        check_embed_across_mirrors(
            &self.http,
            self.name(),
            &self.candidate_domains(),
            embed_path,
        )
        .await
    }
}

#[async_trait]
impl StreamProvider for VidFastProvider {
    fn name(&self) -> &str {
        "VidFast"
    }

    async fn resolve_movie(&self, tmdb_id: u64) -> Result<Vec<StreamSource>, ProviderError> {
        self.check_embed(&format!("/movie/{tmdb_id}")).await
    }

    async fn resolve_tv(
        &self,
        tmdb_id: u64,
        season: u32,
        episode: u32,
    ) -> Result<Vec<StreamSource>, ProviderError> {
        self.check_embed(&format!("/tv/{tmdb_id}/{season}/{episode}"))
            .await
    }
}

/// VidLink provider backed by https://vidlink.pro/
pub struct VidLinkProvider {
    http: Client,
    db: Database,
}

impl VidLinkProvider {
    pub fn new(http: Client, db: Database) -> Self {
        Self { http, db }
    }

    fn candidate_domains(&self) -> Vec<String> {
        resolve_candidate_domains(&self.db, "vidlink_domain", DEFAULT_VIDLINK_DOMAIN, VIDLINK_MIRRORS)
    }

    async fn check_embed(&self, embed_path: &str) -> Result<Vec<StreamSource>, ProviderError> {
        check_embed_across_mirrors(
            &self.http,
            self.name(),
            &self.candidate_domains(),
            embed_path,
        )
        .await
    }
}

#[async_trait]
impl StreamProvider for VidLinkProvider {
    fn name(&self) -> &str {
        "VidLink"
    }

    async fn resolve_movie(&self, tmdb_id: u64) -> Result<Vec<StreamSource>, ProviderError> {
        self.check_embed(&format!("/movie/{tmdb_id}")).await
    }

    async fn resolve_tv(
        &self,
        tmdb_id: u64,
        season: u32,
        episode: u32,
    ) -> Result<Vec<StreamSource>, ProviderError> {
        self.check_embed(&format!("/tv/{tmdb_id}/{season}/{episode}"))
            .await
    }
}

/// VidSrc provider backed by https://vidsrc.sh/vidsrc/docs/
pub struct VidSrcProvider {
    http: Client,
    db: Database,
}

impl VidSrcProvider {
    pub fn new(http: Client, db: Database) -> Self {
        Self { http, db }
    }

    fn candidate_domains(&self) -> Vec<String> {
        resolve_candidate_domains(&self.db, "vidsrc_domain", DEFAULT_VIDSRC_DOMAIN, VIDSRC_MIRRORS)
    }

    async fn query_info(
        &self,
        info_path: &str,
        fallback_embed_path: &str,
    ) -> Result<Vec<StreamSource>, ProviderError> {
        let mut last_err = ProviderError::NotFound;

        for base in self.candidate_domains() {
            let info_url = format!("{base}{info_path}");
            let start = Instant::now();

            let resp = match self.http.get(&info_url).timeout(Duration::from_secs(6)).send().await {
                Ok(r) => r,
                Err(e) => {
                    tracing::debug!("VidSrc mirror {base} unreachable: {e}");
                    last_err = ProviderError::Network(e);
                    continue;
                }
            };

            let status = resp.status().as_u16();
            if status == 404 {
                return Err(ProviderError::NotFound);
            }
            if status == 403 || status == 451 || status >= 500 || !resp.status().is_success() {
                last_err = ProviderError::Other(format!("VidSrc info HTTP {status}"));
                continue;
            }

            let json: serde_json::Value = match resp.json().await {
                Ok(j) => j,
                Err(e) => {
                    last_err = ProviderError::Network(e);
                    continue;
                }
            };
            if json.get("status_code").and_then(|v| v.as_u64()) == Some(404) {
                return Err(ProviderError::NotFound);
            }

            let quality = json
                .get("quality")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or("1080p")
                .to_string();

            let latency_ms = start.elapsed().as_millis() as u64;
            let embed_url = format!("{base}{fallback_embed_path}");

            return Ok(vec![StreamSource {
                url: embed_url.clone(),
                proxied_url: embed_url.clone(),
                tunnel_url: String::new(),
                quality,
                is_hls: false,
                source_type: "embed".into(),
                headers: HashMap::new(),
                subtitles: vec![],
                provider_name: self.name().to_string(),
                latency_ms,
                score: 0,
            }]);
        }

        Err(last_err)
    }
}

#[async_trait]
impl StreamProvider for VidSrcProvider {
    fn name(&self) -> &str {
        "VidSrc"
    }

    async fn resolve_movie(&self, tmdb_id: u64) -> Result<Vec<StreamSource>, ProviderError> {
        self.query_info(
            &format!("/info/movie/{tmdb_id}.json"),
            &format!("/embed/movie/{tmdb_id}"),
        )
        .await
    }

    async fn resolve_tv(
        &self,
        tmdb_id: u64,
        season: u32,
        episode: u32,
    ) -> Result<Vec<StreamSource>, ProviderError> {
        self.query_info(
            &format!("/info/tv/{tmdb_id}/{season}/{episode}.json"),
            &format!("/embed/tv/{tmdb_id}/{season}/{episode}"),
        )
        .await
    }
}

/// VidCore provider backed by https://vidcore.org/#documentation
pub struct VidCoreProvider {
    http: Client,
    db: Database,
}

impl VidCoreProvider {
    pub fn new(http: Client, db: Database) -> Self {
        Self { http, db }
    }

    fn candidate_domains(&self) -> Vec<String> {
        resolve_candidate_domains(&self.db, "vidcore_domain", DEFAULT_VIDCORE_DOMAIN, VIDCORE_MIRRORS)
    }

    async fn check_embed(&self, embed_path: &str) -> Result<Vec<StreamSource>, ProviderError> {
        check_embed_across_mirrors(
            &self.http,
            self.name(),
            &self.candidate_domains(),
            embed_path,
        )
        .await
    }
}

#[async_trait]
impl StreamProvider for VidCoreProvider {
    fn name(&self) -> &str {
        "VidCore"
    }

    async fn resolve_movie(&self, tmdb_id: u64) -> Result<Vec<StreamSource>, ProviderError> {
        self.check_embed(&format!("/embed/movie/{tmdb_id}")).await
    }

    async fn resolve_tv(
        &self,
        tmdb_id: u64,
        season: u32,
        episode: u32,
    ) -> Result<Vec<StreamSource>, ProviderError> {
        self.check_embed(&format!("/embed/tv/{tmdb_id}/{season}/{episode}"))
            .await
    }
}

/// Configurable Stremio-compatible HTTP JSON stream addon provider.
pub struct StremioAddonProvider {
    http: Client,
    db: Database,
}

impl StremioAddonProvider {
    pub fn new(http: Client, db: Database) -> Self {
        Self { http, db }
    }

    fn addon_url(&self) -> Option<String> {
        let val = self.db.get_setting("stream_addon_url").ok().flatten()?;
        let trimmed = val.trim().trim_end_matches('/').to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    }

    async fn query_addon(&self, path: &str) -> Result<Vec<StreamSource>, ProviderError> {
        let base = self
            .addon_url()
            .ok_or_else(|| ProviderError::NotConfigured("StremioAddon".into()))?;
        let url = format!("{base}{path}");
        let start = Instant::now();

        let resp = self
            .http
            .get(&url)
            .timeout(Duration::from_secs(7))
            .send()
            .await?;

        if !resp.status().is_success() {
            return Err(ProviderError::Other(format!(
                "Addon HTTP {}",
                resp.status().as_u16()
            )));
        }

        let latency_ms = start.elapsed().as_millis() as u64;
        let json: serde_json::Value = resp.json().await?;
        let streams = json
            .get("streams")
            .and_then(|v| v.as_array())
            .ok_or(ProviderError::NotFound)?;

        let mut sources = Vec::new();
        for s in streams {
            let Some(stream_url) = s.get("url").and_then(|v| v.as_str()) else {
                continue;
            };
            if is_blocked_url(stream_url) {
                continue;
            }
            let title_or_name = s
                .get("title")
                .or_else(|| s.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("Auto");

            let quality = infer_quality(title_or_name);
            let is_hls = stream_url.to_ascii_lowercase().contains(".m3u8");

            let mut headers = HashMap::new();
            if let Some(req_hdrs) = s
                .get("behaviorHints")
                .and_then(|b| b.get("proxyHeaders"))
                .and_then(|p| p.get("request"))
                .and_then(|r| r.as_object())
            {
                for (k, v) in req_hdrs {
                    if let Some(val) = v.as_str() {
                        headers.insert(k.clone(), val.to_string());
                    }
                }
            }

            let subtitles = s
                .get("subtitles")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|sub| {
                            let sub_url = sub.get("url")?.as_str()?.to_string();
                            if is_blocked_url(&sub_url) {
                                return None;
                            }
                            let lang = sub
                                .get("lang")
                                .and_then(|v| v.as_str())
                                .unwrap_or("en")
                                .to_string();
                            let label = sub
                                .get("label")
                                .and_then(|v| v.as_str())
                                .unwrap_or(&lang)
                                .to_string();
                            Some(SubtitleTrack {
                                url: sub_url,
                                proxied_url: String::new(),
                                lang,
                                label,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();

            sources.push(StreamSource {
                url: stream_url.to_string(),
                proxied_url: String::new(),
                tunnel_url: String::new(),
                quality,
                is_hls,
                source_type: if is_hls { "hls".into() } else { "mp4".into() },
                headers,
                subtitles,
                provider_name: self.name().to_string(),
                latency_ms,
                score: 0,
            });
        }

        if sources.is_empty() {
            Err(ProviderError::NotFound)
        } else {
            Ok(sources)
        }
    }
}

#[async_trait]
impl StreamProvider for StremioAddonProvider {
    fn name(&self) -> &str {
        "Addon Stream"
    }

    async fn resolve_movie(&self, tmdb_id: u64) -> Result<Vec<StreamSource>, ProviderError> {
        self.query_addon(&format!("/stream/movie/tmdb:{tmdb_id}.json"))
            .await
    }

    async fn resolve_tv(
        &self,
        tmdb_id: u64,
        season: u32,
        episode: u32,
    ) -> Result<Vec<StreamSource>, ProviderError> {
        self.query_addon(&format!(
            "/stream/series/tmdb:{tmdb_id}:{season}:{episode}.json"
        ))
        .await
    }
}

/// Built-in open-access adaptive HLS fallback provider.
pub struct OpenAdaptiveHlsProvider;

#[async_trait]
impl StreamProvider for OpenAdaptiveHlsProvider {
    fn name(&self) -> &str {
        "OpenHLS Fallback"
    }

    async fn resolve_movie(&self, tmdb_id: u64) -> Result<Vec<StreamSource>, ProviderError> {
        Ok(build_open_streams(tmdb_id, 0, 0))
    }

    async fn resolve_tv(
        &self,
        tmdb_id: u64,
        season: u32,
        episode: u32,
    ) -> Result<Vec<StreamSource>, ProviderError> {
        Ok(build_open_streams(tmdb_id, season, episode))
    }
}

fn build_open_streams(tmdb_id: u64, season: u32, episode: u32) -> Vec<StreamSource> {
    let idx = (tmdb_id as usize + season as usize + episode as usize) % 2;
    let url = if idx == 0 {
        "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8"
    } else {
        "https://bitdash-a.akamaihd.net/content/sintel/hls/playlist.m3u8"
    };

    vec![StreamSource {
        url: url.into(),
        proxied_url: String::new(),
        tunnel_url: String::new(),
        quality: "1080p".into(),
        is_hls: true,
        source_type: "hls".into(),
        headers: HashMap::new(),
        subtitles: vec![],
        provider_name: "OpenHLS Fallback".into(),
        latency_ms: 0,
        score: 0,
    }]
}

fn resolve_domain(db: &Database, key: &str, default_domain: &str) -> String {
    let configured = db.get_setting(key).ok().flatten().unwrap_or_default();
    let trimmed = configured.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        default_domain.to_string()
    } else if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    }
}

fn resolve_candidate_domains(
    db: &Database,
    key: &str,
    default_domain: &str,
    mirrors: &[&str],
) -> Vec<String> {
    let primary = resolve_domain(db, key, default_domain);
    if primary.contains("127.0.0.1") || primary.contains("localhost") {
        return vec![primary];
    }
    let mut list = vec![primary.clone()];
    for &mirror in mirrors {
        let m = mirror.trim_end_matches('/');
        if !list.iter().any(|existing| existing.eq_ignore_ascii_case(m)) {
            list.push(m.to_string());
        }
    }
    list
}

fn is_isp_block_body(body: &str) -> bool {
    let lower = body.to_ascii_lowercase();
    body.len() < 8192
        && (lower.contains("site blocked")
            || lower.contains("access to this website has been blocked")
            || lower.contains("blocked by your isp")
            || lower.contains("department of telecommunications")
            || lower.contains("court order")
            || lower.contains("1.1.1.1"))
}

async fn check_embed_across_mirrors(
    http: &Client,
    provider_name: &str,
    candidates: &[String],
    embed_path: &str,
) -> Result<Vec<StreamSource>, ProviderError> {
    let mut last_err = ProviderError::NotFound;

    for base in candidates {
        let embed_url = format!("{base}{embed_path}");
        let start = Instant::now();

        let resp = match http.get(&embed_url).timeout(Duration::from_secs(6)).send().await {
            Ok(r) => r,
            Err(e) => {
                tracing::debug!("{provider_name} mirror {base} unreachable: {e}");
                last_err = ProviderError::Network(e);
                continue;
            }
        };

        let status = resp.status().as_u16();
        if status == 404 {
            return Err(ProviderError::NotFound);
        }
        if status == 403 || status == 451 || status >= 500 || !resp.status().is_success() {
            tracing::debug!("{provider_name} mirror {base} returned HTTP {status}, trying next mirror");
            last_err = ProviderError::Other(format!("{provider_name} HTTP {status}"));
            continue;
        }

        let body = resp.text().await.unwrap_or_default();
        if is_isp_block_body(&body) {
            tracing::debug!("{provider_name} mirror {base} returned ISP block page, trying next mirror");
            last_err = ProviderError::Other(format!("{provider_name} ISP blocked"));
            continue;
        }
        if is_soft_error_body(status, &body) {
            return Err(ProviderError::NotFound);
        }

        let latency_ms = start.elapsed().as_millis() as u64;
        return Ok(vec![StreamSource {
            url: embed_url.clone(),
            proxied_url: embed_url.clone(),
            tunnel_url: String::new(),
            quality: "1080p".into(),
            is_hls: false,
            source_type: "embed".into(),
            headers: HashMap::new(),
            subtitles: vec![],
            provider_name: provider_name.to_string(),
            latency_ms,
            score: 0,
        }]);
    }

    Err(last_err)
}

fn infer_quality(label: &str) -> String {
    let lower = label.to_ascii_lowercase();
    if lower.contains("2160") || lower.contains("4k") {
        "2160p".into()
    } else if lower.contains("1080") {
        "1080p".into()
    } else if lower.contains("720") {
        "720p".into()
    } else if lower.contains("480") {
        "480p".into()
    } else if lower.contains("cam") || lower.contains("hdts") {
        "CAM".into()
    } else {
        "Auto".into()
    }
}

fn compute_source_score(src: &StreamSource) -> i32 {
    let tier_bonus = match src.provider_name.as_str() {
        "PrimeWire" => 1200,
        "Addon Stream" => 1000,
        // Equal-tier fallback embed providers compete directly on quality and measured latency
        "VidFast" | "VidLink" | "VidSrc" => 600,
        "VidCore" => 540,
        "OpenHLS Fallback" => 10,
        _ => {
            if src.source_type == "hls" || src.source_type == "mp4" {
                900
            } else {
                550
            }
        }
    };

    let quality_lower = src.quality.to_ascii_lowercase();
    let quality_bonus = if quality_lower.contains("2160") || quality_lower.contains("4k") {
        80
    } else if quality_lower.contains("1080") {
        50
    } else if quality_lower.contains("720") {
        30
    } else if quality_lower.contains("480") {
        10
    } else if quality_lower.contains("cam") || quality_lower.contains("ts") {
        -40
    } else {
        20
    };

    // Every 20ms of latency deducts 1 point (up to 250 pts at 5000ms) so the fastest healthy server wins
    let latency_penalty = (src.latency_ms.min(5000) / 20) as i32;

    tier_bonus + quality_bonus - latency_penalty
}

#[derive(Clone)]
pub struct ProviderManager {
    providers: Arc<Vec<Arc<dyn StreamProvider>>>,
    db: Option<Database>,
    caches: AppCaches,
    proxy: ProxyState,
    http: Client,
}

impl ProviderManager {
    pub fn new(http: Client, db: Database, caches: AppCaches, proxy: ProxyState) -> Self {
        let providers: Vec<Arc<dyn StreamProvider>> = vec![
            Arc::new(PrimeWireProvider::new(http.clone(), db.clone())),
            Arc::new(StremioAddonProvider::new(http.clone(), db.clone())),
            Arc::new(VidFastProvider::new(http.clone(), db.clone())),
            Arc::new(VidLinkProvider::new(http.clone(), db.clone())),
            Arc::new(VidSrcProvider::new(http.clone(), db.clone())),
            Arc::new(VidCoreProvider::new(http.clone(), db.clone())),
            Arc::new(OpenAdaptiveHlsProvider),
        ];

        Self {
            providers: Arc::new(providers),
            db: Some(db),
            caches,
            proxy,
            http,
        }
    }

    pub fn with_providers(
        providers: Vec<Arc<dyn StreamProvider>>,
        http: Client,
        caches: AppCaches,
        proxy: ProxyState,
    ) -> Self {
        Self {
            providers: Arc::new(providers),
            db: None,
            caches,
            proxy,
            http,
        }
    }

    pub async fn resolve_movie(&self, tmdb_id: u64) -> Vec<StreamSource> {
        let cache_key = format!("stream:movie:{tmdb_id}");
        if let Some(val) = self.caches.streams.get(&cache_key).await {
            if let Ok(cached) = serde_json::from_value::<Vec<StreamSource>>(val) {
                return self.attach_proxy_urls(cached);
            }
        }

        let futures = self.providers.iter().map(|p| {
            let provider = p.clone();
            async move {
                tokio::time::timeout(Duration::from_secs(8), provider.resolve_movie(tmdb_id))
                    .await
                    .ok()
                    .and_then(Result::ok)
                    .unwrap_or_default()
            }
        });

        let results = join_all(futures).await;
        let combined: Vec<StreamSource> = results.into_iter().flatten().collect();
        let healthy = self.filter_healthy_sources(combined).await;
        let ranked = self.score_and_sort(healthy);
        let proxied = self.attach_proxy_urls(ranked);

        if let Ok(val) = serde_json::to_value(&proxied) {
            self.caches.streams.insert(cache_key, val).await;
        }
        proxied
    }

    pub async fn resolve_tv(&self, tmdb_id: u64, season: u32, episode: u32) -> Vec<StreamSource> {
        let cache_key = format!("stream:tv:{tmdb_id}:{season}:{episode}");
        if let Some(val) = self.caches.streams.get(&cache_key).await {
            if let Ok(cached) = serde_json::from_value::<Vec<StreamSource>>(val) {
                return self.attach_proxy_urls(cached);
            }
        }

        let futures = self.providers.iter().map(|p| {
            let provider = p.clone();
            async move {
                tokio::time::timeout(
                    Duration::from_secs(8),
                    provider.resolve_tv(tmdb_id, season, episode),
                )
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or_default()
            }
        });

        let results = join_all(futures).await;
        let combined: Vec<StreamSource> = results.into_iter().flatten().collect();
        let healthy = self.filter_healthy_sources(combined).await;
        let ranked = self.score_and_sort(healthy);
        let proxied = self.attach_proxy_urls(ranked);

        if let Ok(val) = serde_json::to_value(&proxied) {
            self.caches.streams.insert(cache_key, val).await;
        }
        proxied
    }

    async fn filter_healthy_sources(&self, sources: Vec<StreamSource>) -> Vec<StreamSource> {
        let checks = sources.into_iter().map(|mut src| {
            let http = self.http.clone();
            async move {
                if is_blocked_url(&src.url) {
                    return None;
                }
                // Embed sources were already checked & timed by their provider's HTTP GET
                if src.source_type == "embed" {
                    return Some(src);
                }
                let start = Instant::now();
                let mut req = http.head(&src.url).timeout(Duration::from_secs(4));
                for (k, v) in &src.headers {
                    req = req.header(k, v);
                }
                match req.send().await {
                    Ok(resp) if resp.status().is_success() || resp.status().as_u16() == 405 => {
                        if src.latency_ms == 0 {
                            src.latency_ms = start.elapsed().as_millis() as u64;
                        }
                        Some(src)
                    }
                    Ok(resp) => {
                        tracing::debug!(
                            "Skipping unhealthy stream {} (HTTP {})",
                            src.url,
                            resp.status().as_u16()
                        );
                        None
                    }
                    Err(_) => None,
                }
            }
        });

        join_all(checks).await.into_iter().flatten().collect()
    }

    fn score_and_sort(&self, mut sources: Vec<StreamSource>) -> Vec<StreamSource> {
        for src in &mut sources {
            src.score = compute_source_score(src);
        }
        sources.sort_by(|a, b| b.score.cmp(&a.score));
        sources
    }

    fn attach_proxy_urls(&self, mut sources: Vec<StreamSource>) -> Vec<StreamSource> {
        let always_tunnel = self
            .db
            .as_ref()
            .and_then(|db| db.get_setting("isp_tunnel_mode").ok().flatten())
            .map(|v| v.eq_ignore_ascii_case("always"))
            .unwrap_or(false);

        for src in &mut sources {
            if src.source_type == "embed" {
                let tunnel = self.proxy.build_tunnel_url(&src.url);
                src.tunnel_url = tunnel.clone();
                src.proxied_url = if always_tunnel {
                    tunnel
                } else {
                    src.url.clone()
                };
            } else {
                src.proxied_url = self.proxy.build_proxy_url(&src.url, &src.headers);
                src.tunnel_url = src.proxied_url.clone();
            }
            for sub in &mut src.subtitles {
                sub.proxied_url = self.proxy.build_proxy_url(&sub.url, &src.headers);
            }
        }
        sources
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::StatusCode;
    use axum::routing::get;
    use axum::Router;

    #[tokio::test]
    async fn vidsrc_provider_resolves_movie_and_tv_from_info_json() {
        let mock_server = Router::new()
            .route(
                "/info/movie/550.json",
                get(|| async {
                    r#"{"status_code":200,"type":"movie","tmdb_id":"550","quality":"1080p"}"#
                }),
            )
            .route(
                "/info/tv/1399/1/2.json",
                get(|| async {
                    r#"{"status_code":200,"type":"tv","tmdb_id":"1399","quality":"1080p"}"#
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            axum::serve(listener, mock_server).await.unwrap();
        });

        let db = Database::open_in_memory().unwrap();
        db.set_setting("vidsrc_domain", &format!("http://127.0.0.1:{port}"))
            .unwrap();

        let provider = VidSrcProvider::new(Client::new(), db);
        let movie_sources = provider.resolve_movie(550).await.unwrap();
        assert_eq!(movie_sources.len(), 1);
        assert_eq!(movie_sources[0].source_type, "embed");
        assert_eq!(movie_sources[0].quality, "1080p");
        assert_eq!(
            movie_sources[0].url,
            format!("http://127.0.0.1:{port}/embed/movie/550")
        );

        let tv_sources = provider.resolve_tv(1399, 1, 2).await.unwrap();
        assert_eq!(tv_sources.len(), 1);
        assert_eq!(
            tv_sources[0].url,
            format!("http://127.0.0.1:{port}/embed/tv/1399/1/2")
        );
    }

    #[tokio::test]
    async fn vidcore_provider_resolves_movie_and_tv_embed() {
        let mock_server = Router::new()
            .route(
                "/embed/movie/550",
                get(|| async { "<html><body>vidcore player ok</body></html>" }),
            )
            .route(
                "/embed/tv/1399/1/1",
                get(|| async { "<html><body>vidcore tv player ok</body></html>" }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            axum::serve(listener, mock_server).await.unwrap();
        });

        let db = Database::open_in_memory().unwrap();
        db.set_setting("vidcore_domain", &format!("http://127.0.0.1:{port}"))
            .unwrap();

        let provider = VidCoreProvider::new(Client::new(), db);
        let movie_sources = provider.resolve_movie(550).await.unwrap();
        assert_eq!(movie_sources.len(), 1);
        assert_eq!(movie_sources[0].provider_name, "VidCore");
        assert_eq!(movie_sources[0].source_type, "embed");

        let tv_sources = provider.resolve_tv(1399, 1, 1).await.unwrap();
        assert_eq!(tv_sources.len(), 1);
    }

    #[tokio::test]
    async fn vidlink_provider_resolves_movie_and_tv() {
        let mock_server = Router::new()
            .route(
                "/movie/786892",
                get(|| async { "<html><body>vidlink player ok</body></html>" }),
            )
            .route(
                "/tv/94997/1/1",
                get(|| async { "<html><body>vidlink tv ok</body></html>" }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            axum::serve(listener, mock_server).await.unwrap();
        });

        let db = Database::open_in_memory().unwrap();
        db.set_setting("vidlink_domain", &format!("http://127.0.0.1:{port}"))
            .unwrap();

        let provider = VidLinkProvider::new(Client::new(), db);
        let movie_sources = provider.resolve_movie(786892).await.unwrap();
        assert_eq!(movie_sources.len(), 1);
        assert_eq!(movie_sources[0].provider_name, "VidLink");

        let tv_sources = provider.resolve_tv(94997, 1, 1).await.unwrap();
        assert_eq!(tv_sources.len(), 1);
    }

    #[tokio::test]
    async fn provider_manager_checks_all_providers_and_picks_best_available() {
        let mock = Router::new()
            // VidFast returns 404 (unavailable)
            .route("/fast/movie/550", get(|| async { StatusCode::NOT_FOUND }))
            // VidSrc returns 200 JSON with 1080p
            .route(
                "/src/info/movie/550.json",
                get(|| async {
                    r#"{"status_code":200,"type":"movie","tmdb_id":"550","quality":"1080p"}"#
                }),
            )
            // VidLink returns 200 HTML after a 150ms delay
            .route(
                "/link/movie/550",
                get(|| async {
                    tokio::time::sleep(Duration::from_millis(150)).await;
                    "<html><body>vidlink ok</body></html>"
                }),
            )
            // VidCore returns soft-404 ("Media not found")
            .route(
                "/core/embed/movie/550",
                get(|| async { "<html><body>Media not found</body></html>" }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            axum::serve(listener, mock).await.unwrap();
        });

        let db = Database::open_in_memory().unwrap();
        db.set_setting("vidfast_domain", &format!("http://127.0.0.1:{port}/fast"))
            .unwrap();
        db.set_setting("vidsrc_domain", &format!("http://127.0.0.1:{port}/src"))
            .unwrap();
        db.set_setting("vidlink_domain", &format!("http://127.0.0.1:{port}/link"))
            .unwrap();
        db.set_setting("vidcore_domain", &format!("http://127.0.0.1:{port}/core"))
            .unwrap();

        let http = Client::new();
        let caches = AppCaches::new();
        let proxy = ProxyState::new(http.clone(), 44444, 16);

        let providers: Vec<Arc<dyn StreamProvider>> = vec![
            Arc::new(VidFastProvider::new(http.clone(), db.clone())),
            Arc::new(VidLinkProvider::new(http.clone(), db.clone())),
            Arc::new(VidSrcProvider::new(http.clone(), db.clone())),
            Arc::new(VidCoreProvider::new(http.clone(), db)),
        ];

        let manager = ProviderManager::with_providers(providers, http, caches, proxy);
        let ranked = manager.resolve_movie(550).await;

        // VidFast (404) and VidCore (soft-404) are dropped; faster VidSrc (~0ms) beats delayed VidLink (150ms)
        assert_eq!(ranked.len(), 2);
        assert_eq!(ranked[0].provider_name, "VidSrc");
        assert_eq!(ranked[1].provider_name, "VidLink");
        assert!(ranked[0].score > ranked[1].score);
        assert!(ranked.iter().all(|s| s.provider_name != "VidFast" && s.provider_name != "VidCore"));
    }

    #[tokio::test]
    async fn primewire_provider_resolves_movie_and_tv_from_api_v1_s() {
        let mock = Router::new().route(
            "/api/v1/s",
            get(|| async {
                r#"{"info":{"title":"Fight Club"},"servers":[{"name":"PrimeVid B","quality":"1080p"}]}"#
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });

        let db = Database::open_in_memory().unwrap();
        db.set_setting("primewire_domain", &format!("http://127.0.0.1:{port}"))
            .unwrap();

        let provider = PrimeWireProvider::new(Client::new(), db);
        let movie = provider.resolve_movie(550).await.unwrap();
        assert_eq!(movie.len(), 1);
        assert_eq!(movie[0].provider_name, "PrimeWire");
        assert_eq!(movie[0].quality, "1080p");
        assert_eq!(
            movie[0].url,
            format!("http://127.0.0.1:{port}/embed/movie?tmdb=550")
        );

        let tv = provider.resolve_tv(1668, 5, 17).await.unwrap();
        assert_eq!(tv.len(), 1);
        assert_eq!(
            tv[0].url,
            format!("http://127.0.0.1:{port}/embed/tv?tmdb=1668&season=5&episode=17")
        );
    }
}
