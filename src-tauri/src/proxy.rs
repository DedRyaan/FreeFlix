use std::collections::{HashMap, HashSet, VecDeque};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::body::{to_bytes, Body};
use axum::extract::{OriginalUri, Path, Query, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{any, get};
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
    pub tunnel_http: Client,
    pub port: u16,
    pub buffer: Arc<Mutex<SegmentRingBuffer>>,
    pub max_bytes: Arc<AtomicUsize>,
    in_flight: Arc<Mutex<HashSet<String>>>,
    tracker: Arc<RwLock<PlaylistTracker>>,
    last_tunnel_origin: Arc<RwLock<Option<(String, String)>>>,
}

impl ProxyState {
    pub fn new(http: Client, port: u16, initial_buffer_mb: usize) -> Self {
        Self::new_with_tunnel(http.clone(), http, port, initial_buffer_mb)
    }

    pub fn new_with_tunnel(
        http: Client,
        tunnel_http: Client,
        port: u16,
        initial_buffer_mb: usize,
    ) -> Self {
        let max_bytes = Arc::new(AtomicUsize::new(
            initial_buffer_mb.clamp(8, 256) * 1024 * 1024,
        ));
        Self {
            http,
            tunnel_http,
            port,
            buffer: Arc::new(Mutex::new(SegmentRingBuffer::new(max_bytes.clone()))),
            max_bytes,
            in_flight: Arc::new(Mutex::new(HashSet::new())),
            tracker: Arc::new(RwLock::new(PlaylistTracker::default())),
            last_tunnel_origin: Arc::new(RwLock::new(None)),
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
        build_tunnel_url_for_port(self.port, target_url)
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

pub fn build_tunnel_url_for_port(port: u16, target_url: &str) -> String {
    if let Ok(parsed) = Url::parse(target_url.trim()) {
        if let Some(host) = parsed.host_str() {
            let host_with_port = match parsed.port() {
                Some(p) => format!("{host}:{p}"),
                None => host.to_string(),
            };
            let scheme = parsed.scheme();
            let path = parsed.path();
            let query = parsed
                .query()
                .map(|q| format!("?{q}"))
                .unwrap_or_default();
            return format!("http://127.0.0.1:{port}/t/{scheme}/{host_with_port}{path}{query}");
        }
    }
    let mut url = Url::parse(&format!("http://127.0.0.1:{port}/tunnel")).unwrap();
    url.query_pairs_mut().append_pair("url", target_url);
    url.to_string()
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
    start_proxy_server_with_tunnel(http.clone(), http, initial_buffer_mb).await
}

pub async fn start_proxy_server_with_tunnel(
    http: Client,
    tunnel_http: Client,
    initial_buffer_mb: usize,
) -> anyhow::Result<ProxyState> {
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0))).await?;
    let port = listener.local_addr()?.port();
    let state = ProxyState::new_with_tunnel(http, tunnel_http, port, initial_buffer_mb.max(16));

    let app = Router::new()
        .route("/health", get(health_handler))
        .route("/proxy", get(proxy_handler))
        .route("/doh-pass", any(doh_pass_handler))
        .route("/tunnel", get(tunnel_redirect_handler))
        .route("/t/{scheme}/{host}", any(tunnel_root_handler))
        .route("/t/{scheme}/{host}/{*rest}", any(tunnel_path_handler))
        .fallback(any(tunnel_referer_fallback))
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

async fn doh_pass_handler(
    State(state): State<ProxyState>,
    Query(query): Query<ProxyQuery>,
    method: Method,
    req_headers: HeaderMap,
    body: Body,
) -> Response {
    let target_url = query.url.trim().to_string();
    let Ok(parsed) = Url::parse(&target_url) else {
        return (StatusCode::BAD_REQUEST, "Invalid target URL").into_response();
    };
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return (StatusCode::BAD_REQUEST, "Unsupported scheme").into_response();
    }
    if is_blocked_url(&target_url) {
        return (StatusCode::FORBIDDEN, "Blocked by FreeFlix AdFilter").into_response();
    }

    let req_method = reqwest::Method::from_bytes(method.as_str().as_bytes())
        .unwrap_or(reqwest::Method::GET);
    let body_bytes = to_bytes(body, 2 * 1024 * 1024).await.unwrap_or_default();

    let mut upstream_req = state.tunnel_http.request(req_method, &target_url);
    for hdr in [
        header::REFERER,
        header::ORIGIN,
        header::ACCEPT,
        header::ACCEPT_LANGUAGE,
        header::RANGE,
        header::COOKIE,
        header::CONTENT_TYPE,
        header::USER_AGENT,
        header::IF_NONE_MATCH,
        header::IF_MODIFIED_SINCE,
    ] {
        if let Some(val) = req_headers.get(&hdr) {
            upstream_req = upstream_req.header(hdr, val);
        }
    }
    if let Some(xrw) = req_headers.get("x-requested-with") {
        upstream_req = upstream_req.header("x-requested-with", xrw);
    }
    if !body_bytes.is_empty() {
        upstream_req = upstream_req.body(body_bytes);
    }

    let resp = match tokio::time::timeout(Duration::from_secs(18), upstream_req.send()).await {
        Ok(Ok(r)) => r,
        Ok(Err(err)) => {
            return (StatusCode::BAD_GATEWAY, format!("DoH pass error: {err}")).into_response()
        }
        Err(_) => {
            return (StatusCode::GATEWAY_TIMEOUT, "DoH pass upstream timeout").into_response()
        }
    };

    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::OK);
    let content_type = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();

    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, &content_type);
    for copy_hdr in [
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
        header::CACHE_CONTROL,
    ] {
        if let Some(val) = resp.headers().get(&copy_hdr) {
            builder = builder.header(copy_hdr, val);
        }
    }
    if status == StatusCode::PARTIAL_CONTENT || resp.headers().contains_key(header::CONTENT_RANGE) {
        if let Some(val) = resp.headers().get(header::CONTENT_LENGTH) {
            builder = builder.header(header::CONTENT_LENGTH, val);
        }
    }
    for sc in resp.headers().get_all(header::SET_COOKIE) {
        builder = builder.header(header::SET_COOKIE, sc);
    }

    let stream = resp.bytes_stream();
    builder
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn tunnel_redirect_handler(
    State(state): State<ProxyState>,
    Query(query): Query<ProxyQuery>,
) -> Response {
    let target_url = query.url.trim().to_string();
    if is_blocked_url(&target_url) {
        return (StatusCode::FORBIDDEN, "Blocked by FreeFlix AdFilter").into_response();
    }
    let rewritten = build_tunnel_url_for_port(state.port, &target_url);
    Redirect::temporary(&rewritten).into_response()
}

async fn tunnel_root_handler(
    State(state): State<ProxyState>,
    Path((scheme, host)): Path<(String, String)>,
    OriginalUri(uri): OriginalUri,
    method: Method,
    req_headers: HeaderMap,
    body: Body,
) -> Response {
    let body_bytes = to_bytes(body, 2 * 1024 * 1024).await.unwrap_or_default();
    forward_tunneled_request(
        state,
        scheme,
        host,
        "/".to_string(),
        uri.query().map(str::to_string),
        method,
        req_headers,
        body_bytes,
    )
    .await
}

async fn tunnel_path_handler(
    State(state): State<ProxyState>,
    Path((scheme, host, rest)): Path<(String, String, String)>,
    OriginalUri(uri): OriginalUri,
    method: Method,
    req_headers: HeaderMap,
    body: Body,
) -> Response {
    let body_bytes = to_bytes(body, 2 * 1024 * 1024).await.unwrap_or_default();
    let path_with_slash = if rest.starts_with('/') {
        rest
    } else {
        format!("/{rest}")
    };
    forward_tunneled_request(
        state,
        scheme,
        host,
        path_with_slash,
        uri.query().map(str::to_string),
        method,
        req_headers,
        body_bytes,
    )
    .await
}

async fn tunnel_referer_fallback(
    State(state): State<ProxyState>,
    OriginalUri(uri): OriginalUri,
    method: Method,
    req_headers: HeaderMap,
    body: Body,
) -> Response {
    let referer = req_headers
        .get(header::REFERER)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();

    let origin = extract_tunnel_origin_from_referer(referer).or_else(|| {
        state
            .last_tunnel_origin
            .try_read()
            .ok()
            .and_then(|g| g.clone())
    });

    if let Some((scheme, host)) = origin {
        let body_bytes = to_bytes(body, 2 * 1024 * 1024).await.unwrap_or_default();
        return forward_tunneled_request(
            state,
            scheme,
            host,
            uri.path().to_string(),
            uri.query().map(str::to_string),
            method,
            req_headers,
            body_bytes,
        )
        .await;
    }

    (StatusCode::NOT_FOUND, "Not Found").into_response()
}

fn extract_tunnel_origin_from_referer(referer: &str) -> Option<(String, String)> {
    let parsed = Url::parse(referer).ok()?;
    let path = parsed.path();
    let rest = path.strip_prefix("/t/")?;
    let mut parts = rest.splitn(3, '/');
    let scheme = parts.next()?.to_string();
    let host = parts.next()?.to_string();
    if (scheme == "http" || scheme == "https") && !host.is_empty() {
        Some((scheme, host))
    } else {
        None
    }
}

fn extract_upstream_referer(referer: &str) -> Option<String> {
    let parsed = Url::parse(referer).ok()?;
    let rest = parsed.path().strip_prefix("/t/")?;
    let mut parts = rest.splitn(3, '/');
    let scheme = parts.next()?;
    let host = parts.next()?;
    let sub_path = parts.next().unwrap_or("");
    if (scheme != "http" && scheme != "https") || host.is_empty() {
        return None;
    }
    let mut out = format!("{scheme}://{host}/{sub_path}");
    if let Some(q) = parsed.query().filter(|q| !q.is_empty()) {
        out.push('?');
        out.push_str(q);
    }
    Some(out)
}

fn rewrite_m3u8_for_tunnel(content: &str, base_url: &Url, proxy_port: u16) -> String {
    let uri_attr_re = Regex::new(r#"URI="([^"]+)""#).unwrap();
    let mut output = String::with_capacity(content.len() * 2);

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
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
                        let tunneled = build_tunnel_url_for_port(proxy_port, &abs_str);
                        format!("URI=\"{tunneled}\"")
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

        if let Ok(abs) = base_url.join(line) {
            let abs_str = abs.to_string();
            if is_blocked_url(&abs_str) {
                continue;
            }
            output.push_str(&build_tunnel_url_for_port(proxy_port, &abs_str));
            output.push('\n');
        } else {
            output.push_str(line);
            output.push('\n');
        }
    }

    output
}

fn rewrite_tunnel_css(css: &str, port: u16, scheme: &str, host: &str) -> String {
    let tunnel_origin = format!("http://127.0.0.1:{port}/t/{scheme}/{host}");
    let url_re = Regex::new(r#"(?i)url\(\s*(['"]?)(/[^/'")][^')]*|//[^')]+|https?://[^')]+)(['"]?)\s*\)"#).unwrap();
    url_re
        .replace_all(css, |caps: &regex::Captures| {
            let quote = &caps[1];
            let raw = caps[2].trim();
            let close_quote = &caps[3];
            let rewritten = if raw.starts_with("//") {
                format!("http://127.0.0.1:{port}/t/https/{}", &raw[2..])
            } else if raw.starts_with('/') {
                format!("{tunnel_origin}{raw}")
            } else if raw.starts_with("http://") || raw.starts_with("https://") {
                if raw.contains("127.0.0.1") || raw.contains("localhost") {
                    raw.to_string()
                } else {
                    build_tunnel_url_for_port(port, raw)
                }
            } else {
                raw.to_string()
            };
            format!("url({quote}{rewritten}{close_quote})")
        })
        .into_owned()
}

fn sanitize_set_cookie(raw: &str) -> String {
    let mut kept = Vec::new();
    for (idx, part) in raw.split(';').enumerate() {
        let trimmed = part.trim();
        if idx == 0 {
            kept.push(trimmed.to_string());
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower == "secure"
            || lower.starts_with("domain=")
            || lower == "samesite=strict"
            || lower == "samesite=none"
        {
            continue;
        }
        kept.push(trimmed.to_string());
    }
    kept.join("; ")
}

fn inject_tunnel_html_rewrites(
    mut html: String,
    port: u16,
    scheme: &str,
    host: &str,
) -> String {
    let tunnel_origin = format!("http://127.0.0.1:{port}/t/{scheme}/{host}");
    let shim = format!(
        r#"<base href="{tunnel_origin}/"><script>(function(){{
  var O={tunnel_origin_json};
  var P='http://127.0.0.1:{port}/t/';
  function rw(u){{
    if(typeof u!=='string')return u;
    var s=u.trim();
    if(!s||s.startsWith('data:')||s.startsWith('blob:')||s.startsWith('javascript:')||s.startsWith('#'))return u;
    if(s.startsWith('http://127.0.0.1:')||s.startsWith('http://localhost:'))return u;
    if(/cloudflare\.com|challenges\.cloudflare|hcaptcha\.com|recaptcha\.net/i.test(s))return u;
    if(s.startsWith('//'))return P+'https/'+s.slice(2);
    if(s.startsWith('/'))return O+s;
    if(s.startsWith('http://')||s.startsWith('https://')){{
      try{{var p=new URL(s);return P+p.protocol.replace(':','')+'/'+p.host+p.pathname+p.search+p.hash;}}catch(e){{return u;}}
    }}
    return u;
  }}
  try{{
    if(navigator.serviceWorker&&navigator.serviceWorker.register){{
      navigator.serviceWorker.register=function(){{return Promise.resolve({{scope:O+'/'}});}};
    }}
  }}catch(e){{}}
  var origFetch=window.fetch;
  if(origFetch){{
    window.fetch=function(input,init){{
      try{{
        if(typeof input==='string')input=rw(input);
        else if(input&&typeof Request!=='undefined'&&input instanceof Request)input=new Request(rw(input.url),input);
      }}catch(e){{}}
      return origFetch.call(this,input,init);
    }};
  }}
  var origOpen=XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open=function(m,u){{
    var args=Array.prototype.slice.call(arguments);
    if(typeof u==='string')args[1]=rw(u);
    return origOpen.apply(this,args);
  }};
  function hookProp(Proto,prop){{
    if(!Proto)return;
    var desc=Object.getOwnPropertyDescriptor(Proto,prop);
    if(desc&&desc.set&&desc.configurable){{
      Object.defineProperty(Proto,prop,{{
        configurable:true,
        enumerable:desc.enumerable,
        get:desc.get,
        set:function(v){{return desc.set.call(this,rw(v));}}
      }});
    }}
  }}
  hookProp(window.HTMLIFrameElement&&HTMLIFrameElement.prototype,'src');
  hookProp(window.HTMLScriptElement&&HTMLScriptElement.prototype,'src');
  hookProp(window.HTMLMediaElement&&HTMLMediaElement.prototype,'src');
  hookProp(window.HTMLSourceElement&&HTMLSourceElement.prototype,'src');
  hookProp(window.HTMLImageElement&&HTMLImageElement.prototype,'src');
  hookProp(window.HTMLLinkElement&&HTMLLinkElement.prototype,'href');
  try{{
    var origSetAttr=Element.prototype.setAttribute;
    Element.prototype.setAttribute=function(name,val){{
      var ln=String(name||'').toLowerCase();
      if((ln==='src'||ln==='href'||ln==='poster'||ln==='data-src')&&typeof val==='string'){{
        val=rw(val);
      }}
      return origSetAttr.call(this,name,val);
    }};
  }}catch(e){{}}
}})();</script>"#,
        tunnel_origin = tunnel_origin,
        tunnel_origin_json = serde_json::to_string(&tunnel_origin).unwrap_or_else(|_| "\"\"".into()),
        port = port
    );

    // Strip restrictive <meta http-equiv="Content-Security-Policy"> so tunneled http://127.0.0.1 scripts/media can run
    let meta_csp_re = Regex::new(r#"(?is)<meta[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>"#).unwrap();
    html = meta_csp_re.replace_all(&html, "").into_owned();

    // Rewrite root-relative HTML src="/...", href="/...", poster="/..." (excluding protocol-relative "//")
    let root_attr_re = Regex::new(r#"(?i)\b(src|href|action|poster|data-src)=(["'])/([^/])"#).unwrap();
    let replacement = format!("${{1}}=${{2}}{tunnel_origin}/${{3}}");
    html = root_attr_re.replace_all(&html, replacement.as_str()).into_owned();

    // Rewrite protocol-relative "//host/..." HTML attributes
    let proto_attr_re = Regex::new(r#"(?i)\b(src|href|action|poster|data-src)=(["'])//([^"']+)(["'])"#).unwrap();
    let proto_repl = format!("${{1}}=${{2}}http://127.0.0.1:{port}/t/https/${{3}}${{4}}");
    html = proto_attr_re.replace_all(&html, proto_repl.as_str()).into_owned();

    // Rewrite absolute http(s):// attributes (except Turnstile/captcha/localhost) so nested iframes/scripts/media stay tunneled
    let abs_attr_re = Regex::new(r#"(?i)\b(src|href|action|poster|data-src)=(["'])(https?)://([^"']+)(["'])"#).unwrap();
    html = abs_attr_re
        .replace_all(&html, |caps: &regex::Captures| {
            let attr = &caps[1];
            let q1 = &caps[2];
            let sc = &caps[3];
            let rest = &caps[4];
            let q2 = &caps[5];
            let lower_rest = rest.to_ascii_lowercase();
            if lower_rest.starts_with("127.0.0.1")
                || lower_rest.starts_with("localhost")
                || lower_rest.contains("cloudflare.com")
                || lower_rest.contains("challenges.cloudflare")
                || lower_rest.contains("hcaptcha.com")
                || lower_rest.contains("recaptcha.net")
            {
                return caps[0].to_string();
            }
            format!("{attr}={q1}http://127.0.0.1:{port}/t/{sc}/{rest}{q2}")
        })
        .into_owned();

    if let Some(pos) = html.to_ascii_lowercase().find("<head>") {
        let insert_at = pos + 6;
        html.insert_str(insert_at, &shim);
    } else {
        html = format!("{shim}{html}");
    }
    html
}

#[allow(clippy::too_many_arguments)]
async fn forward_tunneled_request(
    state: ProxyState,
    scheme: String,
    host: String,
    path_with_slash: String,
    query: Option<String>,
    method: Method,
    req_headers: HeaderMap,
    body_bytes: Bytes,
) -> Response {
    if scheme != "http" && scheme != "https" {
        return (StatusCode::BAD_REQUEST, "Unsupported tunnel scheme").into_response();
    }
    if host.is_empty() {
        return (StatusCode::BAD_REQUEST, "Missing tunnel host").into_response();
    }

    let mut target_url = format!("{scheme}://{host}{path_with_slash}");
    if let Some(q) = query.filter(|q| !q.is_empty()) {
        target_url.push('?');
        target_url.push_str(&q);
    }

    if is_blocked_url(&target_url) {
        return (StatusCode::FORBIDDEN, "Blocked by FreeFlix AdFilter").into_response();
    }

    let req_method = reqwest::Method::from_bytes(method.as_str().as_bytes())
        .unwrap_or(reqwest::Method::GET);

    let incoming_referer = req_headers
        .get(header::REFERER)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let upstream_referer = extract_upstream_referer(incoming_referer)
        .unwrap_or_else(|| format!("{scheme}://{host}/"));
    let upstream_origin = format!("{scheme}://{host}");

    let mut upstream_req = state
        .tunnel_http
        .request(req_method, &target_url)
        .header(header::ORIGIN, &upstream_origin)
        .header(header::REFERER, &upstream_referer);

    for fwd_name in [
        header::CONTENT_TYPE,
        header::RANGE,
        header::ACCEPT,
        header::ACCEPT_LANGUAGE,
        header::IF_NONE_MATCH,
        header::IF_MODIFIED_SINCE,
        header::COOKIE,
    ] {
        if let Some(val) = req_headers.get(&fwd_name) {
            upstream_req = upstream_req.header(fwd_name, val);
        }
    }
    if let Some(xrw) = req_headers.get("x-requested-with") {
        upstream_req = upstream_req.header("x-requested-with", xrw);
    }
    if !body_bytes.is_empty() {
        upstream_req = upstream_req.body(body_bytes);
    }

    let resp = match tokio::time::timeout(Duration::from_secs(18), upstream_req.send()).await {
        Ok(Ok(r)) => r,
        Ok(Err(err)) => {
            return (StatusCode::BAD_GATEWAY, format!("Tunnel error: {err}")).into_response()
        }
        Err(_) => {
            return (StatusCode::GATEWAY_TIMEOUT, "Tunnel upstream response timeout").into_response()
        }
    };

    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::OK);
    let final_url = resp.url().clone();
    let content_type = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let ct_lower = content_type.to_ascii_lowercase();

    let set_cookies: Vec<String> = resp
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(sanitize_set_cookie)
        .collect();

    let final_scheme = final_url.scheme().to_string();
    let final_host = final_url
        .host_str()
        .map(|h| match final_url.port() {
            Some(p) => format!("{h}:{p}"),
            None => h.to_string(),
        })
        .unwrap_or_else(|| host.clone());

    if ct_lower.contains("text/html") {
        if let Ok(mut guard) = state.last_tunnel_origin.try_write() {
            *guard = Some((final_scheme.clone(), final_host.clone()));
        }
        let html = resp.text().await.unwrap_or_default();
        let rewritten =
            inject_tunnel_html_rewrites(html, state.port, &final_scheme, &final_host);
        let mut builder = Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, &content_type);
        for c in &set_cookies {
            builder = builder.header(header::SET_COOKIE, c);
        }
        return builder
            .body(Body::from(rewritten))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    let is_m3u8 = target_url.to_ascii_lowercase().contains(".m3u8")
        || final_url.path().to_ascii_lowercase().ends_with(".m3u8")
        || ct_lower.contains("mpegurl");
    if is_m3u8 {
        if let Ok(text) = resp.text().await {
            let rewritten = rewrite_m3u8_for_tunnel(&text, &final_url, state.port);
            return Response::builder()
                .status(status)
                .header(
                    header::CONTENT_TYPE,
                    "application/vnd.apple.mpegurl; charset=utf-8",
                )
                .body(Body::from(rewritten))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
        }
        return (StatusCode::BAD_GATEWAY, "Failed to read tunneled playlist").into_response();
    }

    if ct_lower.contains("text/css") {
        let css = resp.text().await.unwrap_or_default();
        let rewritten = rewrite_tunnel_css(&css, state.port, &final_scheme, &final_host);
        return Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, &content_type)
            .body(Body::from(rewritten))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    // Stream all binary/media/JS/API responses directly without buffering in RAM
    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, &content_type);
    for copy_hdr in [
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
        header::CACHE_CONTROL,
    ] {
        if let Some(val) = resp.headers().get(&copy_hdr) {
            builder = builder.header(copy_hdr, val);
        }
    }
    if status == StatusCode::PARTIAL_CONTENT || resp.headers().contains_key(header::CONTENT_RANGE) {
        if let Some(val) = resp.headers().get(header::CONTENT_LENGTH) {
            builder = builder.header(header::CONTENT_LENGTH, val);
        }
    }
    for c in &set_cookies {
        builder = builder.header(header::SET_COOKIE, c);
    }
    let stream = resp.bytes_stream();
    builder
        .body(Body::from_stream(stream))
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

    #[tokio::test]
    async fn tunnel_preserves_query_params_and_proxies_root_relative_calls() {
        let upstream = Router::new()
            .route(
                "/embed/tv",
                get(|Query(q): Query<HashMap<String, String>>| async move {
                    let tmdb = q.get("tmdb").cloned().unwrap_or_default();
                    let season = q.get("season").cloned().unwrap_or_default();
                    let episode = q.get("episode").cloned().unwrap_or_default();
                    (
                        [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
                        format!(
                            "<html><head></head><body><script src=\"/assets/app.js\"></script>tmdb={tmdb}&s={season}&e={episode}</body></html>"
                        ),
                    )
                }),
            )
            .route("/assets/app.js", get(|| async { "console.log('ok');" }));

        let up_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            axum::serve(up_listener, upstream).await.unwrap();
        });

        let http = Client::new();
        let proxy = start_proxy_server(http.clone(), 16).await.unwrap();

        let tunnel_url = build_tunnel_url_for_port(
            proxy.port,
            &format!("http://127.0.0.1:{up_port}/embed/tv?tmdb=1668&season=1&episode=8"),
        );
        assert!(tunnel_url.contains("?tmdb=1668&season=1&episode=8"));

        let html = http.get(&tunnel_url).send().await.unwrap().text().await.unwrap();
        assert!(html.contains("tmdb=1668&s=1&e=8"));
        assert!(html.contains(&format!(
            "http://127.0.0.1:{}/t/http/127.0.0.1:{up_port}/assets/app.js",
            proxy.port
        )));

        // Also verify Referer-based fallback for root-relative fetches
        let fallback_resp = http
            .get(format!("http://127.0.0.1:{}/assets/app.js", proxy.port))
            .header(header::REFERER, &tunnel_url)
            .send()
            .await
            .unwrap();
        assert_eq!(fallback_resp.status(), reqwest::StatusCode::OK);
        assert_eq!(fallback_resp.text().await.unwrap(), "console.log('ok');");

        // Verify fallback still works even when Referer was truncated to origin-only
        let origin_only_resp = http
            .get(format!("http://127.0.0.1:{}/assets/app.js", proxy.port))
            .header(header::REFERER, format!("http://127.0.0.1:{}/", proxy.port))
            .send()
            .await
            .unwrap();
        assert_eq!(origin_only_resp.status(), reqwest::StatusCode::OK);
        assert_eq!(origin_only_resp.text().await.unwrap(), "console.log('ok');");
    }

    #[test]
    fn tunnel_rewrites_m3u8_and_css_to_tunnel_routes() {
        let base = Url::parse("https://cdn.example.com/hls/master.m3u8").unwrap();
        let m3u8 = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"/keys/k.bin\"\nseg0.ts\nhttps://other.cdn.net/seg1.ts\n";
        let out = rewrite_m3u8_for_tunnel(m3u8, &base, 41234);
        assert!(out.contains("http://127.0.0.1:41234/t/https/cdn.example.com/keys/k.bin"));
        assert!(out.contains("http://127.0.0.1:41234/t/https/cdn.example.com/hls/seg0.ts"));
        assert!(out.contains("http://127.0.0.1:41234/t/https/other.cdn.net/seg1.ts"));

        let css = "@font-face{src:url('/fonts/a.woff2')} body{background:url(\"https://img.cdn.net/bg.jpg\")}";
        let css_out = rewrite_tunnel_css(css, 41234, "https", "example.com");
        assert!(css_out.contains("http://127.0.0.1:41234/t/https/example.com/fonts/a.woff2"));
        assert!(css_out.contains("http://127.0.0.1:41234/t/https/img.cdn.net/bg.jpg"));
    }

    #[tokio::test]
    async fn doh_pass_streams_response_and_blocks_ads() {
        let upstream = Router::new().route(
            "/embed/test",
            get(|| async {
                (
                    [
                        (header::CONTENT_TYPE, "text/html; charset=utf-8"),
                        (header::SET_COOKIE, "session=abc123; Path=/; HttpOnly"),
                    ],
                    "<html>hello-doh-pass</html>",
                )
            }),
        );

        let up_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let up_port = up_listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            axum::serve(up_listener, upstream).await.unwrap();
        });

        let http = Client::new();
        let proxy = start_proxy_server(http.clone(), 16).await.unwrap();

        let target = format!("http://127.0.0.1:{up_port}/embed/test");
        let resp = http
            .get(format!("http://127.0.0.1:{}/doh-pass", proxy.port))
            .query(&[("url", target.as_str())])
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        assert!(resp
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .contains("session=abc123"));
        assert_eq!(resp.text().await.unwrap(), "<html>hello-doh-pass</html>");

        let ad_resp = http
            .get(format!("http://127.0.0.1:{}/doh-pass", proxy.port))
            .query(&[("url", "https://doubleclick.net/pixel.js")])
            .send()
            .await
            .unwrap();
        assert_eq!(ad_resp.status(), reqwest::StatusCode::FORBIDDEN);
    }
}
