use std::collections::HashMap;

use serde::Serialize;
use tauri::State;

use crate::db::{
    AddWatchlistInput, UpsertWatchProgressInput, WatchHistoryEntry, WatchProgress, WatchlistItem,
};
use crate::error::{AppError, AppResult};
use crate::intro::MediaSegments;
use crate::primewire::{PrimeWireCatalog, PrimeWireDetails};
use crate::stream::StreamSource;
use crate::sync::{SyncResult, VaultStatus};
use crate::tmdb::{Genre, HomeFeed, MediaDetails, SearchResponse, SeasonDetails};
use crate::AppState;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyStats {
    pub port: u16,
    pub cached_segments: usize,
    pub cached_bytes: usize,
    pub max_bytes: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub available: bool,
    pub current_version: String,
    pub version: Option<String>,
    pub body: Option<String>,
    pub date: Option<String>,
    pub apk_url: Option<String>,
}

// ---- Settings ----

#[tauri::command]
pub async fn get_settings(state: State<'_, AppState>) -> AppResult<HashMap<String, String>> {
    let db = state.db.clone();
    let mut map = tokio::task::spawn_blocking(move || db.get_all_settings())
        .await
        .map_err(|e| crate::error::AppError::Internal(e.to_string()))??;
    // Never expose derived sync secrets to the WebView frontend.
    let has_v2_keys = map
        .remove("sync_auth_key")
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
        && map
            .remove("sync_enc_key")
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
    let is_v2 = map.get("sync_mode").map(|s| s == "v2").unwrap_or(false) && has_v2_keys;
    map.insert(
        "sync_encrypted".into(),
        if is_v2 { "true".into() } else { "false".into() },
    );
    map.insert(
        "has_builtin_tmdb_key".into(),
        if crate::tmdb::TmdbClient::has_builtin_key() {
            "true".into()
        } else {
            "false".into()
        },
    );
    Ok(map)
}

#[tauri::command]
pub async fn update_setting(
    state: State<'_, AppState>,
    key: String,
    value: String,
) -> AppResult<()> {
    let db = state.db.clone();
    let caches = state.caches.clone();
    let proxy = state.proxy.clone();
    let key_clone = key.clone();
    let val_clone = value.clone();
    tokio::task::spawn_blocking(move || db.set_setting(&key, &value))
        .await
        .map_err(|e| crate::error::AppError::Internal(e.to_string()))??;

    if key_clone == "tmdb_api_key" {
        caches.clear_tmdb_async().await;
    } else if key_clone == "doh_enabled" {
        state.doh.set_enabled(val_clone != "false");
        state.doh.clear_cache();
        caches.clear_all_async().await;
    } else if key_clone == "isp_tunnel_mode"
        || key_clone == "stream_addon_url"
        || key_clone == "primewire_domain"
        || key_clone == "vidfast_domain"
        || key_clone == "vidsrc_domain"
        || key_clone == "vidcore_domain"
        || key_clone == "vidlink_domain"
    {
        caches.streams.invalidate_all();
    } else if key_clone == "proxy_buffer_size_mb" {
        if let Ok(mb) = val_clone.parse::<usize>() {
            proxy.set_buffer_limit_mb(mb);
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn update_settings_batch(
    state: State<'_, AppState>,
    settings: HashMap<String, String>,
) -> AppResult<()> {
    let db = state.db.clone();
    let caches = state.caches.clone();
    let proxy = state.proxy.clone();
    let has_tmdb_key = settings.contains_key("tmdb_api_key");
    let doh_toggle = settings.get("doh_enabled").map(|v| v != "false");
    let has_stream_cfg = settings.contains_key("isp_tunnel_mode")
        || settings.contains_key("stream_addon_url")
        || settings.contains_key("primewire_domain")
        || settings.contains_key("vidfast_domain")
        || settings.contains_key("vidsrc_domain")
        || settings.contains_key("vidcore_domain")
        || settings.contains_key("vidlink_domain");
    let buffer_mb = settings
        .get("proxy_buffer_size_mb")
        .and_then(|v| v.parse::<usize>().ok());

    tokio::task::spawn_blocking(move || db.set_settings_batch(&settings))
        .await
        .map_err(|e| crate::error::AppError::Internal(e.to_string()))??;

    if let Some(enabled) = doh_toggle {
        state.doh.set_enabled(enabled);
        state.doh.clear_cache();
        caches.clear_all_async().await;
    } else if has_tmdb_key {
        caches.clear_tmdb_async().await;
    }
    if has_stream_cfg {
        caches.streams.invalidate_all();
        caches.streams.run_pending_tasks().await;
    }
    if let Some(mb) = buffer_mb {
        proxy.set_buffer_limit_mb(mb);
    }
    Ok(())
}

// ---- Watch Progress & Continue Watching ----

#[tauri::command]
pub async fn upsert_watch_progress(
    state: State<'_, AppState>,
    input: UpsertWatchProgressInput,
) -> AppResult<WatchProgress> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.upsert_watch_progress(&input))
        .await
        .map_err(|e| crate::error::AppError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn get_watch_progress(
    state: State<'_, AppState>,
    tmdb_id: u64,
    media_type: String,
    season: u32,
    episode: u32,
) -> AppResult<Option<WatchProgress>> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.get_watch_progress(tmdb_id, &media_type, season, episode))
        .await
        .map_err(|e| crate::error::AppError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn get_show_progress(
    state: State<'_, AppState>,
    tmdb_id: u64,
) -> AppResult<Vec<WatchProgress>> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.get_show_progress(tmdb_id))
        .await
        .map_err(|e| crate::error::AppError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn list_continue_watching(
    state: State<'_, AppState>,
    limit: Option<u32>,
) -> AppResult<Vec<WatchProgress>> {
    let db = state.db.clone();
    let lim = limit.unwrap_or(24);
    tokio::task::spawn_blocking(move || db.list_continue_watching(lim))
        .await
        .map_err(|e| crate::error::AppError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn remove_continue_watching(
    state: State<'_, AppState>,
    tmdb_id: u64,
    media_type: String,
) -> AppResult<()> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.remove_continue_watching(tmdb_id, &media_type))
        .await
        .map_err(|e| crate::error::AppError::Internal(e.to_string()))?
}

// ---- Watchlist ----

#[tauri::command]
pub async fn list_watchlist(state: State<'_, AppState>) -> AppResult<Vec<WatchlistItem>> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.list_watchlist())
        .await
        .map_err(|e| crate::error::AppError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn add_to_watchlist(
    state: State<'_, AppState>,
    input: AddWatchlistInput,
) -> AppResult<WatchlistItem> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.add_to_watchlist(&input))
        .await
        .map_err(|e| crate::error::AppError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn remove_from_watchlist(
    state: State<'_, AppState>,
    tmdb_id: u64,
    media_type: String,
) -> AppResult<()> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.remove_from_watchlist(tmdb_id, &media_type))
        .await
        .map_err(|e| crate::error::AppError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn is_in_watchlist(
    state: State<'_, AppState>,
    tmdb_id: u64,
    media_type: String,
) -> AppResult<bool> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || db.is_in_watchlist(tmdb_id, &media_type))
        .await
        .map_err(|e| crate::error::AppError::Internal(e.to_string()))?
}

// ---- Watch History ----

#[tauri::command]
pub async fn record_watch_history(
    state: State<'_, AppState>,
    tmdb_id: u64,
    media_type: String,
    season: u32,
    episode: u32,
) -> AppResult<()> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        db.record_watch_history(tmdb_id, &media_type, season, episode)
    })
    .await
    .map_err(|e| crate::error::AppError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn list_watch_history(
    state: State<'_, AppState>,
    limit: Option<u32>,
) -> AppResult<Vec<WatchHistoryEntry>> {
    let db = state.db.clone();
    let lim = limit.unwrap_or(50);
    tokio::task::spawn_blocking(move || db.list_watch_history(lim))
        .await
        .map_err(|e| crate::error::AppError::Internal(e.to_string()))?
}

// ---- Cloud Sync ----

#[tauri::command]
pub async fn sync_now(
    state: State<'_, AppState>,
    force_full: Option<bool>,
) -> AppResult<Option<SyncResult>> {
    state.sync.sync_now(force_full.unwrap_or(false)).await
}

#[tauri::command]
pub async fn sync_check_vault_status(
    state: State<'_, AppState>,
    sync_code: String,
    custom_url: Option<String>,
    custom_key: Option<String>,
) -> AppResult<VaultStatus> {
    state
        .sync
        .check_vault_status(&sync_code, custom_url.as_deref(), custom_key.as_deref())
        .await
}

#[tauri::command]
pub async fn sync_create_encrypted(
    state: State<'_, AppState>,
    sync_code: String,
    pin: String,
    custom_url: Option<String>,
    custom_key: Option<String>,
) -> AppResult<SyncResult> {
    state
        .sync
        .create_encrypted_vault(
            &sync_code,
            &pin,
            custom_url.as_deref(),
            custom_key.as_deref(),
        )
        .await
}

#[tauri::command]
pub async fn sync_join_encrypted(
    state: State<'_, AppState>,
    sync_code: String,
    pin: String,
    custom_url: Option<String>,
    custom_key: Option<String>,
) -> AppResult<SyncResult> {
    state
        .sync
        .join_encrypted_vault(
            &sync_code,
            &pin,
            custom_url.as_deref(),
            custom_key.as_deref(),
        )
        .await
}

// ---- TMDB ----

#[tauri::command]
pub async fn tmdb_get_home_feed(state: State<'_, AppState>) -> AppResult<HomeFeed> {
    state.tmdb.get_home_feed().await
}

#[tauri::command]
pub async fn tmdb_search(
    state: State<'_, AppState>,
    query: String,
    page: Option<u32>,
    media_type: Option<String>,
    year: Option<u32>,
) -> AppResult<SearchResponse> {
    state
        .tmdb
        .search(&query, page.unwrap_or(1), media_type.as_deref(), year)
        .await
}

#[tauri::command]
pub async fn tmdb_discover(
    state: State<'_, AppState>,
    media_type: String,
    genre_id: Option<u64>,
    year: Option<u32>,
    page: Option<u32>,
) -> AppResult<SearchResponse> {
    state
        .tmdb
        .discover(&media_type, genre_id, year, page.unwrap_or(1))
        .await
}

#[tauri::command]
pub async fn tmdb_get_genres(
    state: State<'_, AppState>,
    media_type: String,
) -> AppResult<Vec<Genre>> {
    state.tmdb.get_genres(&media_type).await
}

#[tauri::command]
pub async fn tmdb_get_details(
    state: State<'_, AppState>,
    tmdb_id: u64,
    media_type: String,
) -> AppResult<MediaDetails> {
    state.tmdb.get_details(tmdb_id, &media_type).await
}

#[tauri::command]
pub async fn tmdb_get_season(
    state: State<'_, AppState>,
    tmdb_id: u64,
    season_number: u32,
) -> AppResult<SeasonDetails> {
    state.tmdb.get_season_details(tmdb_id, season_number).await
}

#[tauri::command]
pub async fn clear_caches(state: State<'_, AppState>) -> AppResult<()> {
    state.caches.clear_all_async().await;
    if let Ok(mut buf) = state.proxy.buffer.lock() {
        buf.clear();
    }
    Ok(())
}

// ---- Streams & Local Proxy ----

#[tauri::command]
pub async fn resolve_streams(
    state: State<'_, AppState>,
    tmdb_id: u64,
    media_type: String,
    season: Option<u32>,
    episode: Option<u32>,
    title: Option<String>,
) -> AppResult<Vec<StreamSource>> {
    let is_synthetic_imdb = tmdb_id >= crate::tmdb::SYNTHETIC_IMDB_OFFSET;
    let mut sources = if is_synthetic_imdb {
        vec![]
    } else {
        match media_type.as_str() {
            "movie" => state.providers.resolve_movie(tmdb_id).await,
            "tv" => {
                state
                    .providers
                    .resolve_tv(tmdb_id, season.unwrap_or(1), episode.unwrap_or(1))
                    .await
            }
            other => {
                return Err(AppError::InvalidInput(format!(
                    "Invalid media_type '{other}'"
                )))
            }
        }
    };

    if is_synthetic_imdb {
        if let Some(imdb_id) = state.tmdb.get_imdb_id(tmdb_id, &media_type).await {
            let s_num = season.unwrap_or(1);
            let e_num = episode.unwrap_or(1);
            let vidsrc_embed = if media_type == "tv" {
                format!("https://vidsrc.sh/embed/tv/{imdb_id}/{s_num}/{e_num}")
            } else {
                format!("https://vidsrc.sh/embed/movie/{imdb_id}")
            };
            let pw_embed = if media_type == "tv" {
                format!("https://primewire.mov/embed/tv?imdb={imdb_id}&season={s_num}&episode={e_num}")
            } else {
                format!("https://primewire.mov/embed/movie?imdb={imdb_id}")
            };
            let always_tunnel = state
                .db
                .get_setting("isp_tunnel_mode")
                .ok()
                .flatten()
                .map(|v| v.eq_ignore_ascii_case("always"))
                .unwrap_or(false);

            for (name, url, score) in [
                ("PrimeWire", pw_embed, 1200),
                ("VidSrc", vidsrc_embed, 650),
            ] {
                let tunnel_url = state.proxy.build_tunnel_url(&url);
                sources.push(StreamSource {
                    url: url.clone(),
                    proxied_url: if always_tunnel { tunnel_url.clone() } else { url },
                    tunnel_url,
                    quality: "1080p".into(),
                    is_hls: false,
                    source_type: "embed".into(),
                    headers: HashMap::new(),
                    subtitles: vec![],
                    provider_name: name.into(),
                    latency_ms: 0,
                    score,
                });
            }
        }
    }

    let has_primewire = sources.iter().any(|s| s.provider_name == "PrimeWire");
    if !has_primewire {
        if let Some(ref title_str) = title {
            if let Some(pw_item) = state.primewire.find_by_title(title_str, &media_type).await {
                let embed_url = if media_type == "tv" {
                    format!(
                        "https://primewire.mov/embed/tv?s_id={}&tmdb={tmdb_id}&season={}&episode={}",
                        pw_item.s_id,
                        season.unwrap_or(1),
                        episode.unwrap_or(1)
                    )
                } else {
                    format!(
                        "https://primewire.mov/embed/movie?s_id={}&tmdb={tmdb_id}",
                        pw_item.s_id
                    )
                };
                let tunnel_url = state.proxy.build_tunnel_url(&embed_url);
                let always_tunnel = state
                    .db
                    .get_setting("isp_tunnel_mode")
                    .ok()
                    .flatten()
                    .map(|v| v.eq_ignore_ascii_case("always"))
                    .unwrap_or(false);
                sources.insert(
                    0,
                    StreamSource {
                        url: embed_url.clone(),
                        proxied_url: if always_tunnel { tunnel_url.clone() } else { embed_url },
                        tunnel_url,
                        quality: "1080p".into(),
                        is_hls: false,
                        source_type: "embed".into(),
                        headers: HashMap::new(),
                        subtitles: vec![],
                        provider_name: "PrimeWire".into(),
                        latency_ms: 0,
                        score: 1200,
                    },
                );
            }
        }
    }

    if sources.is_empty() {
        Err(AppError::StreamResolution(
            "No healthy stream sources could be resolved for this title.".into(),
        ))
    } else {
        Ok(sources)
    }
}

#[tauri::command]
pub async fn primewire_get_catalog(state: State<'_, AppState>) -> AppResult<PrimeWireCatalog> {
    state.primewire.get_catalog().await
}

#[tauri::command]
pub async fn primewire_get_details(
    state: State<'_, AppState>,
    s_id: u64,
    media_type: String,
) -> AppResult<PrimeWireDetails> {
    state.primewire.get_details(s_id, &media_type).await
}

#[tauri::command]
pub async fn get_proxy_stats(state: State<'_, AppState>) -> AppResult<ProxyStats> {
    let (cached_segments, cached_bytes, max_bytes) = state.proxy.stats();
    Ok(ProxyStats {
        port: state.proxy.port,
        cached_segments,
        cached_bytes,
        max_bytes,
    })
}

#[tauri::command]
pub async fn get_media_segments(
    state: State<'_, AppState>,
    tmdb_id: u64,
    media_type: String,
    season: Option<u32>,
    episode: Option<u32>,
) -> AppResult<MediaSegments> {
    let imdb_id = tokio::time::timeout(
        std::time::Duration::from_millis(1200),
        state.tmdb.get_imdb_id(tmdb_id, &media_type),
    )
    .await
    .ok()
    .flatten();

    Ok(state
        .intro
        .get_segments(tmdb_id, imdb_id.as_deref(), &media_type, season, episode)
        .await)
}

#[tauri::command]
pub fn set_pip_mode(
    app: tauri::AppHandle,
    enabled: bool,
    aspect_ratio: Option<f64>,
) -> AppResult<()> {
    if enabled {
        crate::enter_pip_window(&app, aspect_ratio);
    } else {
        crate::exit_pip_and_restore(&app);
    }
    Ok(())
}

#[tauri::command]
pub fn set_pip_aspect_ratio(app: tauri::AppHandle, aspect_ratio: f64) -> AppResult<()> {
    crate::set_pip_aspect_ratio(&app, aspect_ratio);
    Ok(())
}

#[tauri::command]
pub fn get_pip_mode(app: tauri::AppHandle) -> bool {
    crate::get_pip_mode_flag(&app)
}

#[tauri::command]
pub fn restore_from_tray(app: tauri::AppHandle) -> AppResult<()> {
    crate::exit_pip_and_restore(&app);
    Ok(())
}

#[tauri::command]
pub fn hide_to_tray(app: tauri::AppHandle) -> AppResult<()> {
    crate::hide_to_tray_window(&app);
    Ok(())
}

#[tauri::command]
pub fn get_app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn build_updater(
    app: &tauri::AppHandle,
    custom_url: Option<String>,
) -> AppResult<tauri_plugin_updater::Updater> {
    use tauri_plugin_updater::UpdaterExt;
    let mut builder = app.updater_builder();
    if let Some(raw) = custom_url.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        let parsed = url::Url::parse(&raw)
            .map_err(|e| AppError::InvalidInput(format!("Invalid update manifest URL: {e}")))?;
        builder = builder
            .endpoints(vec![parsed])
            .map_err(|e| AppError::InvalidInput(format!("Update endpoint error: {e}")))?;
    }
    builder
        .build()
        .map_err(|e| AppError::Internal(format!("Updater init failed: {e}")))
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn is_newer_semver(remote: &str, current: &str) -> bool {
    let parse = |s: &str| -> (u64, u64, u64) {
        let clean = s.trim().trim_start_matches('v');
        let mut parts = clean.split('.').map(|p| {
            p.split(|c: char| !c.is_ascii_digit())
                .next()
                .and_then(|d| d.parse::<u64>().ok())
                .unwrap_or(0)
        });
        (
            parts.next().unwrap_or(0),
            parts.next().unwrap_or(0),
            parts.next().unwrap_or(0),
        )
    };
    parse(remote) > parse(current)
}

#[tauri::command]
pub async fn check_for_updates(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> AppResult<UpdateCheckResult> {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let current_version = app.package_info().version.to_string();
        let base_manifest_url = state
            .db
            .get_setting("update_manifest_url")
            .ok()
            .flatten()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                "https://github.com/DedRyaan/FreeFlix/releases/latest/download/latest.json".into()
            });
        // Bypass any stale CDN edge cache right after a release is published.
        let sep = if base_manifest_url.contains('?') { '&' } else { '?' };
        let manifest_url = format!("{base_manifest_url}{sep}t={}", chrono::Utc::now().timestamp());

        // Try system DNS first on mobile: carriers like Airtel LTE (IPv6/CGNAT) can stall
        // on IPv4-only DoH answers for github.com, while system DNS resolves in <1s.
        // Fall back to the DoH client only if system DNS fails (e.g. ISP DNS blocks GitHub).
        let sys_client = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(5))
            .timeout(std::time::Duration::from_secs(10))
            .user_agent("FreeFlix-Android-Updater/1.0")
            .build()
            .ok();

        let resp = match sys_client {
            Some(ref c) => match c
                .get(&manifest_url)
                .header("Cache-Control", "no-cache")
                .send()
                .await
            {
                Ok(r) => r,
                Err(_) => state
                    .http
                    .get(&manifest_url)
                    .header("Cache-Control", "no-cache")
                    .timeout(std::time::Duration::from_secs(10))
                    .send()
                    .await
                    .map_err(|e| AppError::Internal(format!("Update check failed: {e}")))?,
            },
            None => state
                .http
                .get(&manifest_url)
                .header("Cache-Control", "no-cache")
                .timeout(std::time::Duration::from_secs(10))
                .send()
                .await
                .map_err(|e| AppError::Internal(format!("Update check failed: {e}")))?,
        };

        if !resp.status().is_success() {
            return Err(AppError::Internal(format!(
                "Update manifest returned HTTP {}",
                resp.status().as_u16()
            )));
        }

        let json: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| AppError::Internal(format!("Invalid update manifest: {e}")))?;

        let remote_version = json
            .get("version")
            .and_then(|v| v.as_str())
            .unwrap_or(&current_version)
            .to_string();
        let available = is_newer_semver(&remote_version, &current_version);
        let clean_ver = remote_version.trim_start_matches('v');
        let apk_url = if available {
            json.get("android_apk_url")
                .and_then(|u| u.as_str())
                .or_else(|| {
                    json.get("platforms")
                        .and_then(|p| p.get("android-arm64"))
                        .and_then(|a| a.get("url"))
                        .and_then(|u| u.as_str())
                })
                .map(str::to_string)
                .or_else(|| {
                    Some(format!(
                        "https://github.com/DedRyaan/FreeFlix/releases/download/v{clean_ver}/FreeFlix_android_arm64.apk"
                    ))
                })
        } else {
            None
        };

        return Ok(UpdateCheckResult {
            available,
            current_version,
            version: if available { Some(remote_version) } else { None },
            body: json.get("notes").and_then(|v| v.as_str()).map(str::to_string),
            date: json.get("pub_date").and_then(|v| v.as_str()).map(str::to_string),
            apk_url,
        });
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let custom_url = state.db.get_setting("update_manifest_url").ok().flatten();
        let current_version = app.package_info().version.to_string();
        let updater = build_updater(&app, custom_url)?;
        let update = updater
            .check()
            .await
            .map_err(|e| AppError::Internal(format!("Update check failed: {e}")))?;

        match update {
            Some(u) => Ok(UpdateCheckResult {
                available: true,
                current_version,
                version: Some(u.version),
                body: u.body,
                date: u.date.map(|d| d.to_string()),
                apk_url: None,
            }),
            None => Ok(UpdateCheckResult {
                available: false,
                current_version,
                version: None,
                body: None,
                date: None,
                apk_url: None,
            }),
        }
    }
}

#[tauri::command]
pub async fn install_update(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> AppResult<()> {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = (app, state);
        return Err(AppError::InvalidInput(
            "Use the native Android APK installer prompt to install updates.".into(),
        ));
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        use std::sync::{
            atomic::{AtomicU64, Ordering},
            Arc,
        };
        use tauri::Emitter;

        let custom_url = state.db.get_setting("update_manifest_url").ok().flatten();
        let updater = build_updater(&app, custom_url)?;
        let Some(update) = updater
            .check()
            .await
            .map_err(|e| AppError::Internal(format!("Update check failed: {e}")))?
        else {
            return Err(AppError::InvalidInput("No update is currently available.".into()));
        };

        let downloaded = Arc::new(AtomicU64::new(0));
        let downloaded_cb = downloaded.clone();
        let app_cb = app.clone();
        let app_done = app.clone();

        let _ = app.emit("freeflix://update-progress", 0u8);
        update
            .download_and_install(
                move |chunk, total| {
                    let cur = downloaded_cb.fetch_add(chunk as u64, Ordering::Relaxed) + chunk as u64;
                    if let Some(t) = total.filter(|&v| v > 0) {
                        let pct = ((cur as f64 / t as f64) * 100.0).round().clamp(0.0, 99.0) as u8;
                        let _ = app_cb.emit("freeflix://update-progress", pct);
                    }
                },
                move || {
                    let _ = app_done.emit("freeflix://update-progress", 100u8);
                },
            )
            .await
            .map_err(|e| AppError::Internal(format!("Failed to install update: {e}")))?;

        app.restart();
    }
}
