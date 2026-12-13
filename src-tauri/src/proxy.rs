use std::collections::{HashMap, HashSet, VecDeque};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::{Query, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use bytes::Bytes;
use regex::Regex;
use reqwest::Client;
use serde::Deserialize;
use tokio::sync::RwLock;
use tower_http::cors::CorsLayer;
use url::Url;

use crate::adblock::is_blocked_url;

const DEFAULT_MAX_BUFFER_BYTES: usize = 64 * 1024 * 1024;
const SEGMENT_TTL: Duration = Duration::from_secs(300);
const LOOKAHEAD_COUNT: usize = 4;
const MAX_TRACKED_PLAYLISTS: usize = 16;

#[derive(Clone)]
struct CachedSegment {
    data: Bytes,
    content_type: String,
    inserted_at: Instant,
}

pub struct SegmentRingBuffer {
    order: VecDeque<String>,
    entries: HashMap<String, CachedSegment>,
    total_bytes: usize,
    max_bytes: Arc<AtomicUsize>,
}

impl SegmentRingBuffer {
    pub fn new(max_bytes: Arc<AtomicUsize>) -> Self {
        Self {
            order: VecDeque::new(),
            entries: HashMap::new(),
            total_bytes: 0,
            max_bytes,
        }
    }

    pub fn get(&mut self, key: &str) -> Option<(Bytes, String)> {
        self.evict_expired();
        let entry = self.entries.get(key)?;
        Some((entry.data.clone(), entry.content_type.clone()))
    }

    pub fn insert(&mut self, key: String, data: Bytes, content_type: String) {
        self.evict_expired();
        let max_bytes = self.max_bytes.load(Ordering::Relaxed).max(8 * 1024 * 1024);
        let size = data.len();

        // Never allow a single oversized object to wipe the entire ring buffer
        if size == 0 || size > max_bytes / 2 {
            return;
        }

        if let Some(existing) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(existing.data.len());
            self.order.retain(|k| k != &key);
        }

        while self.total_bytes + size > max_bytes {
            let Some(oldest_key) = self.order.pop_front() else {
                break;
            };
            if let Some(removed) = self.entries.remove(&oldest_key) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.data.len());
            }
        }

        self.order.push_back(key.clone());
        self.entries.insert(
            key,
            CachedSegment {
                data,
                content_type,
                inserted_at: Instant::now(),
            },
        );
        self.total_bytes += size;
    }

    pub fn stats(&self) -> (usize, usize) {
        (self.entries.len(), self.total_bytes)
    }

    pub fn clear(&mut self) {
        self.order.clear();
        self.entries.clear();
        self.total_bytes = 0;
    }

    fn evict_expired(&mut self) {
        let now = Instant::now();
        while let Some(front_key) = self.order.front() {
            let expired = self
                .entries
                .get(front_key)
                .map(|e| now.duration_since(e.inserted_at) > SEGMENT_TTL)
                .unwrap_or(true);
            if !expired {
                break;
            }
            if let Some(key) = self.order.pop_front() {
                if let Some(removed) = self.entries.remove(&key) {
                    self.total_bytes = self.total_bytes.saturating_sub(removed.data.len());
                }
            }
        }
    }
}

#[derive(Default)]
struct PlaylistTracker {
    order: VecDeque<String>,
    playlists: HashMap<String, Vec<String>>,
    segment_index: HashMap<String, (String, usize)>,
}

impl PlaylistTracker {
    fn record_playlist(&mut self, playlist_url: String, segments: Vec<String>) {
        if segments.is_empty() {
            return;
        }
        if let Some(old_segs) = self.playlists.remove(&playlist_url) {
            for seg in old_segs {
                self.segment_index.remove(&seg);
            }
        } else {
            self.order.push_back(playlist_url.clone());
        }

        while self.order.len() > MAX_TRACKED_PLAYLISTS {
            if let Some(oldest) = self.order.pop_front() {
                if let Some(old_segs) = self.playlists.remove(&oldest) {
                    for seg in old_segs {
                        self.segment_index.remove(&seg);
                    }
                }
            }
        }

        for (idx, seg) in segments.iter().enumerate() {
            self.segment_index
                .insert(seg.clone(), (playlist_url.clone(), idx));
        }
        self.playlists.insert(playlist_url, segments);
    }

    fn next_segments(&self, segment_url: &str, count: usize) -> Vec<String> {
        let Some((playlist_url, idx)) = self.segment_index.get(segment_url) else {
            return Vec::new();
        };
        let Some(segs) = self.playlists.get(playlist_url) else {
            return Vec::new();
        };
        segs.iter()
            .skip(idx + 1)
            .take(count)
            .cloned()
            .collect()
    }
}

#[derive(Clone)]
pub struct ProxyState {
    pub http: Client,
    pub port: u16,
    pub buffer: Arc<Mutex<SegmentRingBuffer>>,
    pub max_bytes: Arc<AtomicUsize>,
    in_flight: Arc<Mutex<HashSet<String>>>,
    tracker: Arc<RwLock<PlaylistTracker>>,
}

impl ProxyState {
    pub fn new(http: Client, port: u16, initial_buffer_mb: usize) -> Self {
        let max_bytes = Arc::new(AtomicUsize::new(
            initial_buffer_mb.clamp(8, 256) * 1024 * 1024,
        ));
        Self {
            http,
            port,
            buffer: Arc::new(Mutex::new(SegmentRingBuffer::new(max_bytes.clone()))),
            max_bytes,
            in_flight: Arc::new(Mutex::new(HashSet::new())),
            tracker: Arc::new(RwLock::new(PlaylistTracker::default())),
        }
    }

    pub fn set_buffer_limit_mb(&self, mb: usize) {
        let bytes = mb.clamp(8, 256) * 1024 * 1024;
        self.max_bytes.store(bytes, Ordering::Relaxed);
    }

    pub fn build_proxy_url(&self, target_url: &str, headers: &HashMap<String, String>) -> String {
        build_proxy_url_for_port(self.port, target_url, headers)
    }

    pub fn build_tunnel_url(&self, target_url: &str) -> String {
        let mut url = Url::parse(&format!("http://127.0.0.1:{}/tunnel", self.port)).unwrap();
        url.query_pairs_mut().append_pair("url", target_url);
        url.to_string()
    }

    pub fn stats(&self) -> (usize, usize, usize) {
        let (count, bytes) = self.buffer.lock().map(|b| b.stats()).unwrap_or((0, 0));
        let max = self.max_bytes.load(Ordering::Relaxed);
        (count, bytes, max)
    }
}

pub fn encode_headers(headers: &HashMap<String, String>) -> Option<String> {
    if headers.is_empty() {
        return None;
    }
    let json = serde_json::to_vec(headers).ok()?;
    Some(URL_SAFE_NO_PAD.encode(json))
}

pub fn decode_headers(encoded: Option<&str>) -> HashMap<String, String> {
    let Some(raw) = encoded else {
        return HashMap::new();
    };
    let Ok(bytes) = URL_SAFE_NO_PAD.decode(raw) else {
        return HashMap::new();
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

pub fn build_proxy_url_for_port(
    port: u16,
    target_url: &str,
    headers: &HashMap<String, String>,
) -> String {
    let mut url = Url::parse(&format!("http://127.0.0.1:{port}/proxy")).unwrap();
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("url", target_url);
        if let Some(h) = encode_headers(headers) {
            pairs.append_pair("h", &h);
        }
    }
    url.to_string()
}

pub async fn start_proxy_server(
    http: Client,
    initial_buffer_mb: usize,
) -> anyhow::Result<ProxyState> {
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0))).await?;
    let port = listener.local_addr()?.port();
    let state = ProxyState::new(http, port, initial_buffer_mb.max(16));

    let app = Router::new()
        .route("/health", get(health_handler))
        .route("/proxy", get(proxy_handler))
        .route("/tunnel", get(tunnel_handler))
        .layer(CorsLayer::permissive())
        .with_state(state.clone());

    tokio::spawn(async move {
        if let Err(err) = axum::serve(listener, app).await {
            tracing::error!("Local HLS proxy server exited: {err}");
        }
    });

    tracing::info!("Local HLS proxy listening on http://127.0.0.1:{port}");
    Ok(state)
}

#[derive(Deserialize)]
struct ProxyQuery {
    url: String,
    h: Option<String>,
}

async fn health_handler(State(state): State<ProxyState>) -> impl IntoResponse {
    let (segments, bytes, max_bytes) = state.stats();
    axum::Json(serde_json::json!({
        "status": "ok",
        "port": state.port,
        "cachedSegments": segments,
        "cachedBytes": bytes,
        "maxBytes": max_bytes,
    }))
}

async fn proxy_handler(
    State(state): State<ProxyState>,
    Query(query): Query<ProxyQuery>,
    req_headers: HeaderMap,
) -> Response {
    let target_url = query.url.trim().to_string();
    if is_blocked_url(&target_url) {
        tracing::warn!("Proxy ad-filter blocked URL: {}", target_url);
        return (StatusCode::FORBIDDEN, "Blocked by FreeFlix AdFilter").into_response();
    }

    let custom_headers = decode_headers(query.h.as_deref());
    let range_header = req_headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    // Serve instantaneously from RAM ring buffer when cached (and not a byte-range slice)
    if range_header.is_none() {
        if let Ok(mut buf) = state.buffer.lock() {
            if let Some((bytes, content_type)) = buf.get(&target_url) {
                spawn_lookahead_prefetch(state.clone(), target_url.clone(), custom_headers.clone());
                return build_bytes_response(StatusCode::OK, bytes, &content_type, true);
            }
        }
    }

    // Build upstream request with spoofed headers
    let mut upstream_req = state
        .http
        .get(&target_url)
        .timeout(Duration::from_secs(20));

    for (k, v) in &custom_headers {
        if let (Ok(name), Ok(val)) = (
            HeaderName::from_bytes(k.as_bytes()),
            HeaderValue::from_str(v),
        ) {
            upstream_req = upstream_req.header(name, val);
        }
    }

    if let Some(ref rng) = range_header {
        upstream_req = upstream_req.header(header::RANGE, rng);
    }

    let upstream_resp = match upstream_req.send().await {
        Ok(r) => r,
        Err(err) => {
            tracing::warn!("Proxy upstream error for {target_url}: {err}");
            return (StatusCode::BAD_GATEWAY, format!("Upstream error: {err}")).into_response();
        }
    };

    let status = upstream_resp.status();
    if !status.is_success() && status != StatusCode::PARTIAL_CONTENT {
        return (
            StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY),
            format!("Upstream returned HTTP {}", status.as_u16()),
        )
            .into_response();
    }

    let final_url = upstream_resp.url().clone();
    let content_type = upstream_resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();

    let is_m3u8 = target_url.to_ascii_lowercase().contains(".m3u8")
        || final_url.path().to_ascii_lowercase().ends_with(".m3u8")
        || content_type.to_ascii_lowercase().contains("mpegurl");

    if is_m3u8 {
        let text = match upstream_resp.text().await {
            Ok(t) => t,
            Err(err) => {
                return (
                    StatusCode::BAD_GATEWAY,
                    format!("Failed to read playlist: {err}"),
                )
                    .into_response()
            }
        };

        let (rewritten, media_segments) =
            rewrite_m3u8_playlist(&text, &final_url, state.port, &custom_headers);

        if !media_segments.is_empty() {
            let mut tracker = state.tracker.write().await;
            tracker.record_playlist(target_url.clone(), media_segments.clone());
            drop(tracker);
            // Warm up segments 0..3 immediately on playlist fetch
            for seg_url in media_segments.into_iter().take(3) {
                prefetch_one(state.clone(), seg_url, custom_headers.clone());
            }
        }

        return (
            StatusCode::OK,
            [(
                header::CONTENT_TYPE,
                "application/vnd.apple.mpegurl; charset=utf-8",
            )],
            rewritten,
        )
            .into_response();
    }

    // For byte-range MP4 / large streams, stream directly without full buffering
    if range_header.is_some()
        || content_type.starts_with("video/mp4")
        || target_url.to_ascii_lowercase().contains(".mp4")
    {
        let mut builder = Response::builder().status(status.as_u16());
        builder = builder.header(header::CONTENT_TYPE, &content_type);
        if let Some(len) = upstream_resp.headers().get(header::CONTENT_LENGTH) {
            builder = builder.header(header::CONTENT_LENGTH, len);
        }
        if let Some(cr) = upstream_resp.headers().get(header::CONTENT_RANGE) {
            builder = builder.header(header::CONTENT_RANGE, cr);
        }
        builder = builder.header(header::ACCEPT_RANGES, "bytes");
        let stream = upstream_resp.bytes_stream();
        return builder
            .body(Body::from_stream(stream))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    // Media segment (.ts / .m4s / .aac / .vtt): read bytes, cache in ring buffer, and lookahead pre-fetch N+1..N+3
    let bytes = match upstream_resp.bytes().await {
        Ok(b) => b,
        Err(err) => {
            return (
                StatusCode::BAD_GATEWAY,
                format!("Failed to read segment: {err}"),
            )
                .into_response()
        }
    };

    if let Ok(mut buf) = state.buffer.lock() {
        buf.insert(target_url.clone(), bytes.clone(), content_type.clone());
    }

    spawn_lookahead_prefetch(state, target_url, custom_headers);
    build_bytes_response(StatusCode::OK, bytes, &content_type, false)
}

async fn tunnel_handler(
    State(state): State<ProxyState>,
    Query(query): Query<ProxyQuery>,
) -> Response {
    let target_url = query.url.trim().to_string();
    if is_blocked_url(&target_url) {
        return (StatusCode::FORBIDDEN, "Blocked by FreeFlix AdFilter").into_response();
    }

    let resp = match state
        .http
        .get(&target_url)
        .timeout(Duration::from_secs(15))
        .send()
        .await
    {
        Ok(r) => r,
        Err(err) => {
            return (StatusCode::BAD_GATEWAY, format!("Tunnel error: {err}")).into_response()
        }
    };

    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::OK);
    let final_url = resp.url().clone();
    let content_type = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("text/html; charset=utf-8")
        .to_string();

    if content_type.to_ascii_lowercase().contains("text/html") {
        let mut html = resp.text().await.unwrap_or_default();
        let base_href = format!(
            "{}://{}/",
            final_url.scheme(),
            final_url.host_str().unwrap_or_default()
        );
        let base_tag = format!("<base href=\"{base_href}\">");
        if let Some(pos) = html.to_ascii_lowercase().find("<head>") {
            let insert_at = pos + 6;
            html.insert_str(insert_at, &base_tag);
        } else {
            html = format!("{base_tag}{html}");
        }
        return Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, &content_type)
            .body(Body::from(html))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    let bytes = resp.bytes().await.unwrap_or_default();
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, &content_type)
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn build_bytes_response(
    status: StatusCode,
    bytes: Bytes,
    content_type: &str,
    cache_hit: bool,
) -> Response {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CONTENT_LENGTH, bytes.len())
        .header("X-FreeFlix-Cache", if cache_hit { "HIT" } else { "MISS" })
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn spawn_lookahead_prefetch(
    state: ProxyState,
    current_segment_url: String,
    headers: HashMap<String, String>,
) {
    tokio::spawn(async move {
        let next_urls = {
            let tracker = state.tracker.read().await;
            tracker.next_segments(&current_segment_url, LOOKAHEAD_COUNT)
        };
        for seg_url in next_urls {
            prefetch_one(state.clone(), seg_url, headers.clone());
        }
    });
}

struct InFlightGuard {
    set: Arc<Mutex<HashSet<String>>>,
    key: String,
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        if let Ok(mut set) = self.set.lock() {
            set.remove(&self.key);
        }
    }
}

fn prefetch_one(state: ProxyState, seg_url: String, headers: HashMap<String, String>) {
    if is_blocked_url(&seg_url) {
        return;
    }

    // Already cached?
    if let Ok(mut buf) = state.buffer.lock() {
        if buf.get(&seg_url).is_some() {
            return;
        }
    }

    // Already downloading?
    if let Ok(mut set) = state.in_flight.lock() {
        if !set.insert(seg_url.clone()) {
            return;
        }
    }

    tokio::spawn(async move {
        let _guard = InFlightGuard {
            set: state.in_flight.clone(),
            key: seg_url.clone(),
        };

        let mut req = state.http.get(&seg_url).timeout(Duration::from_secs(15));
        for (k, v) in &headers {
            if let (Ok(name), Ok(val)) = (
                HeaderName::from_bytes(k.as_bytes()),
                HeaderValue::from_str(v),
            ) {
                req = req.header(name, val);
            }
        }

        if let Ok(resp) = req.send().await {
            if resp.status().is_success() {
                let ct = resp
                    .headers()
                    .get(header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("video/mp2t")
                    .to_string();
                if let Ok(bytes) = resp.bytes().await {
                    if let Ok(mut buf) = state.buffer.lock() {
                        buf.insert(seg_url.clone(), bytes, ct);
                    }
                }
            }
        }
    });
}

pub fn rewrite_m3u8_playlist(
    content: &str,
    base_url: &Url,
    proxy_port: u16,
    headers: &HashMap<String, String>,
) -> (String, Vec<String>) {
    let uri_attr_re = Regex::new(r#"URI="([^"]+)""#).unwrap();
    let mut output = String::with_capacity(content.len() * 2);
    let mut media_segments = Vec::new();
    let mut in_ad_cue = false;
    let mut skip_next_uri = false;

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }

        // Strip SCTE-35 / ad cue-out blocks
        if line.starts_with("#EXT-X-CUE-OUT") || line.starts_with("#EXT-X-OATCLS-SCTE35") {
            in_ad_cue = true;
            continue;
        }
        if line.starts_with("#EXT-X-CUE-IN") {
            in_ad_cue = false;
            continue;
        }
        if in_ad_cue {
            continue;
        }

        if line.starts_with('#') {
            if line.contains("URI=\"") {
                let rewritten_tag = uri_attr_re.replace_all(line, |caps: &regex::Captures| {
                    let raw_uri = &caps[1];
                    if let Ok(abs) = base_url.join(raw_uri) {
                        let abs_str = abs.to_string();
                        if is_blocked_url(&abs_str) {
                            return "URI=\"\"".to_string();
                        }
                        let proxied = build_proxy_url_for_port(proxy_port, &abs_str, headers);
                        format!("URI=\"{proxied}\"")
                    } else {
                        caps[0].to_string()
                    }
                });
                output.push_str(&rewritten_tag);
                output.push('\n');
            } else {
                output.push_str(line);
                output.push('\n');
            }
            continue;
        }

        if skip_next_uri {
            skip_next_uri = false;
            continue;
        }

        // Media segment or child playlist URI
        if let Ok(abs) = base_url.join(line) {
            let abs_str = abs.to_string();
            if is_blocked_url(&abs_str) {
                continue;
            }
            if !abs.path().to_ascii_lowercase().ends_with(".m3u8") {
                media_segments.push(abs_str.clone());
            }
            let proxied = build_proxy_url_for_port(proxy_port, &abs_str, headers);
            output.push_str(&proxied);
            output.push('\n');
        } else {
            output.push_str(line);
            output.push('\n');
        }
    }

    (output, media_segments)
}

pub fn default_buffer_bytes() -> usize {
    DEFAULT_MAX_BUFFER_BYTES
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_buffer_enforces_byte_cap_without_leaking() {
        let max_bytes = Arc::new(AtomicUsize::new(8 * 1024 * 1024));
        let mut buf = SegmentRingBuffer::new(max_bytes);

        // Insert 5 x 2MB segments = 10MB into 8MB cap => oldest 2MB evicted, total <= 8MB
        let chunk = Bytes::from(vec![7u8; 2 * 1024 * 1024]);
        for i in 0..5 {
            buf.insert(format!("seg-{i}"), chunk.clone(), "video/mp2t".into());
        }

        let (count, total) = buf.stats();
        assert_eq!(count, 4);
        assert_eq!(total, 8 * 1024 * 1024);
        assert!(buf.get("seg-0").is_none());
        assert!(buf.get("seg-4").is_some());
    }

    #[test]
    fn rewrites_m3u8_relative_and_key_uris_and_strips_ads() {
        let playlist = "\
#EXTM3U
#EXT-X-VERSION:3
#EXT-X-KEY:METHOD=AES-128,URI=\"keys/enc.key\"
#EXTINF:6.0,
seg001.ts
#EXT-X-CUE-OUT:30
#EXTINF:15.0,
https://doubleclick.net/ad_seg.ts
#EXT-X-CUE-IN
#EXTINF:6.0,
seg002.ts
";
        let base = Url::parse("https://cdn.example.com/vod/master/index.m3u8").unwrap();
        let mut headers = HashMap::new();
        headers.insert("Referer".into(), "https://player.example.com/".into());

        let (rewritten, segments) = rewrite_m3u8_playlist(playlist, &base, 45678, &headers);
        assert_eq!(segments.len(), 2);
        assert_eq!(segments[0], "https://cdn.example.com/vod/master/seg001.ts");
        assert_eq!(segments[1], "https://cdn.example.com/vod/master/seg002.ts");
        assert!(rewritten.contains("http://127.0.0.1:45678/proxy?url=https%3A%2F%2Fcdn.example.com%2Fvod%2Fmaster%2Fkeys%2Fenc.key"));
        assert!(!rewritten.contains("doubleclick.net"));
        assert!(!rewritten.contains("EXT-X-CUE-OUT"));
    }

    #[tokio::test]
    async fn proxy_prefetches_lookahead_segments_and_blocks_ads() {
        let upstream = Router::new()
            .route(
                "/stream/playlist.m3u8",
                get(|| async {
                    "#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n#EXTINF:4.0,\nseg1.ts\n#EXTINF:4.0,\nseg2.ts\n"
                }),
            )
            .route("/stream/seg0.ts", get(|| async { "SEG0_BYTES" }))
            .route("/stream/seg1.ts", get(|| async { "SEG1_BYTES" }))
            .route("/stream/seg2.ts", get(|| async { "SEG2_BYTES" }));

        let up_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            axum::serve(up_listener, upstream).await.unwrap();
        });

        let http = Client::new();
        let proxy = start_proxy_server(http.clone(), 16).await.unwrap();

        // 1. Ad domain must be blocked with 403
        let ad_proxy_url = build_proxy_url_for_port(
            proxy.port,
            "https://doubleclick.net/vast/preroll.xml",
            &HashMap::new(),
        );
        let ad_resp = http.get(&ad_proxy_url).send().await.unwrap();
        assert_eq!(ad_resp.status(), reqwest::StatusCode::FORBIDDEN);

        // 2. Fetch playlist via proxy -> triggers pre-fetch of seg0/seg1
        let pl_url = format!("http://127.0.0.1:{up_port}/stream/playlist.m3u8");
        let pl_proxy_url = build_proxy_url_for_port(proxy.port, &pl_url, &HashMap::new());
        let pl_text = http.get(&pl_proxy_url).send().await.unwrap().text().await.unwrap();
        assert!(pl_text.contains(&format!("http://127.0.0.1:{}/proxy", proxy.port)));

        // Wait briefly for background tokio prefetch tasks to populate RAM ring buffer
        tokio::time::sleep(Duration::from_millis(200)).await;

        let seg1_proxy_url = build_proxy_url_for_port(
            proxy.port,
            &format!("http://127.0.0.1:{up_port}/stream/seg1.ts"),
            &HashMap::new(),
        );
        let seg1_resp = http.get(&seg1_proxy_url).send().await.unwrap();
        assert_eq!(seg1_resp.status(), reqwest::StatusCode::OK);
        assert_eq!(
            seg1_resp
                .headers()
                .get("X-FreeFlix-Cache")
                .and_then(|v| v.to_str().ok()),
            Some("HIT")
        );
        assert_eq!(seg1_resp.text().await.unwrap(), "SEG1_BYTES");
    }
}
