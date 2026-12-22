use std::time::Duration;

use reqwest::Client;
use serde::{Deserialize, Serialize};

use crate::cache::AppCaches;

const THEINTRODB_BASE: &str = "https://api.theintrodb.org/v3/media";
const INTRODB_APP_BASE: &str = "https://api.introdb.app/segments";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentWindow {
    pub start_secs: f64,
    pub end_secs: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MediaSegments {
    pub intro: Option<SegmentWindow>,
    pub recap: Option<SegmentWindow>,
    pub credits: Option<SegmentWindow>,
    pub source: String,
}

#[derive(Clone)]
pub struct IntroClient {
    http: Client,
    caches: AppCaches,
}

impl IntroClient {
    pub fn new(http: Client, caches: AppCaches) -> Self {
        Self { http, caches }
    }

    pub async fn get_segments(
        &self,
        tmdb_id: u64,
        imdb_id: Option<&str>,
        media_type: &str,
        season: Option<u32>,
        episode: Option<u32>,
    ) -> MediaSegments {
        self.get_segments_from_bases(
            THEINTRODB_BASE,
            INTRODB_APP_BASE,
            tmdb_id,
            imdb_id,
            media_type,
            season,
            episode,
        )
        .await
    }

    pub async fn get_segments_from_bases(
        &self,
        theintrodb_url: &str,
        introdb_app_url: &str,
        tmdb_id: u64,
        imdb_id: Option<&str>,
        media_type: &str,
        season: Option<u32>,
        episode: Option<u32>,
    ) -> MediaSegments {
        let cache_key = format!(
            "intro:{}:{}:{}:{}:{}",
            tmdb_id,
            imdb_id.unwrap_or(""),
            media_type,
            season.unwrap_or(0),
            episode.unwrap_or(0)
        );

        if let Some(cached) = self.caches.tmdb.get(&cache_key).await {
            if let Ok(segs) = serde_json::from_value::<MediaSegments>(cached) {
                return segs;
            }
        }

        let (tidb_raw, idb_raw) = tokio::join!(
            self.fetch_theintrodb_raw(theintrodb_url, tmdb_id, media_type, season, episode),
            self.fetch_introdb_app_raw(introdb_app_url, imdb_id, media_type, season, episode)
        );

        let tidb_hit = tidb_raw.intro.is_some()
            || tidb_raw.recap.is_some()
            || tidb_raw.credits.is_some();
        let idb_hit = idb_raw.intro.is_some()
            || idb_raw.recap.is_some()
            || idb_raw.credits.is_some();

        let source = match (tidb_hit, idb_hit) {
            (true, true) => "TheIntroDB + IntroDB".to_string(),
            (true, false) => "TheIntroDB".to_string(),
            (false, true) => "IntroDB".to_string(),
            (false, false) => String::new(),
        };

        // Prefer IntroDB when TheIntroDB omits start_ms (null) and IntroDB reports a cold open (> 5s),
        // or suppress when IntroDB explicitly declares no_intro and TheIntroDB has no intro.
        let intro = match (tidb_raw.intro, idb_raw.intro) {
            (Some(t), Some(i)) if !t.explicit_start && i.explicit_start && i.window.start_secs > 5.0 => {
                Some(i.window)
            }
            (Some(t), _) => Some(t.window),
            (None, _) if idb_raw.no_intro => None,
            (None, Some(i)) => Some(i.window),
            (None, None) => None,
        };

        let merged = MediaSegments {
            intro,
            recap: tidb_raw.recap.or(idb_raw.recap),
            credits: tidb_raw.credits.or(idb_raw.credits),
            source,
        };

        if let Ok(val) = serde_json::to_value(&merged) {
            self.caches.tmdb.insert(cache_key, val).await;
        }
        merged
    }

    async fn fetch_theintrodb_raw(
        &self,
        base_url: &str,
        tmdb_id: u64,
        media_type: &str,
        season: Option<u32>,
        episode: Option<u32>,
    ) -> RawSegments {
        let mut query: Vec<(&str, String)> = vec![("tmdb_id", tmdb_id.to_string())];
        if media_type == "tv" {
            if let (Some(s), Some(e)) = (season, episode) {
                query.push(("season", s.to_string()));
                query.push(("episode", e.to_string()));
            }
        }

        let resp = match self
            .http
            .get(base_url)
            .query(&query)
            .timeout(Duration::from_millis(1800))
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => r,
            _ => return RawSegments::default(),
        };

        let json: serde_json::Value = match resp.json().await {
            Ok(v) => v,
            Err(_) => return RawSegments::default(),
        };

        RawSegments {
            intro: parse_first_window_with_meta(json.get("intro"), 0.0),
            recap: parse_first_window(json.get("recap"), 0.0),
            credits: parse_first_window(json.get("credits"), 0.0),
            no_intro: false,
        }
    }

    async fn fetch_introdb_app_raw(
        &self,
        base_url: &str,
        imdb_id: Option<&str>,
        media_type: &str,
        season: Option<u32>,
        episode: Option<u32>,
    ) -> RawSegments {
        let Some(imdb) = imdb_id.filter(|s| !s.is_empty()) else {
            return RawSegments::default();
        };

        let mut query: Vec<(&str, String)> = vec![("imdb_id", imdb.to_string())];
        if media_type == "tv" {
            if let (Some(s), Some(e)) = (season, episode) {
                query.push(("season", s.to_string()));
                query.push(("episode", e.to_string()));
            }
        } else {
            query.push(("is_movie", "true".into()));
        }

        let resp = match self
            .http
            .get(base_url)
            .query(&query)
            .timeout(Duration::from_millis(1800))
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => r,
            _ => return RawSegments::default(),
        };

        let json: serde_json::Value = match resp.json().await {
            Ok(v) => v,
            Err(_) => return RawSegments::default(),
        };

        let no_intro = json
            .get("no_intro")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        RawSegments {
            intro: if no_intro {
                None
            } else {
                parse_introdb_app_window_with_meta(json.get("intro"))
            },
            recap: parse_introdb_app_window(json.get("recap")),
            credits: parse_introdb_app_window(json.get("outro")),
            no_intro,
        }
    }
}

#[derive(Debug, Clone)]
struct ParsedWindow {
    window: SegmentWindow,
    explicit_start: bool,
}

#[derive(Debug, Clone, Default)]
struct RawSegments {
    intro: Option<ParsedWindow>,
    recap: Option<SegmentWindow>,
    credits: Option<SegmentWindow>,
    no_intro: bool,
}

fn parse_first_window_with_meta(
    arr_val: Option<&serde_json::Value>,
    default_start: f64,
) -> Option<ParsedWindow> {
    let first = arr_val?.as_array()?.first()?;
    let start_ms = first.get("start_ms").and_then(|v| v.as_f64());
    let end_ms = first.get("end_ms").and_then(|v| v.as_f64());

    match (start_ms, end_ms) {
        (Some(s), Some(e)) if e > s => Some(ParsedWindow {
            window: SegmentWindow {
                start_secs: s / 1000.0,
                end_secs: e / 1000.0,
            },
            explicit_start: true,
        }),
        (None, Some(e)) if e > 0.0 => Some(ParsedWindow {
            window: SegmentWindow {
                start_secs: default_start,
                end_secs: e / 1000.0,
            },
            explicit_start: false,
        }),
        (Some(s), None) if s > 0.0 => Some(ParsedWindow {
            window: SegmentWindow {
                start_secs: s / 1000.0,
                end_secs: f64::MAX,
            },
            explicit_start: true,
        }),
        _ => None,
    }
}

fn parse_first_window(arr_val: Option<&serde_json::Value>, default_start: f64) -> Option<SegmentWindow> {
    parse_first_window_with_meta(arr_val, default_start).map(|p| p.window)
}

fn parse_introdb_app_window_with_meta(obj_val: Option<&serde_json::Value>) -> Option<ParsedWindow> {
    let obj = obj_val?.as_object()?;
    let start_secs = obj
        .get("start_sec")
        .and_then(|v| v.as_f64())
        .or_else(|| obj.get("start_ms").and_then(|v| v.as_f64()).map(|ms| ms / 1000.0));
    let end_secs = obj
        .get("end_sec")
        .and_then(|v| v.as_f64())
        .or_else(|| obj.get("end_ms").and_then(|v| v.as_f64()).map(|ms| ms / 1000.0));

    match (start_secs, end_secs) {
        (Some(s), Some(e)) if e > s => Some(ParsedWindow {
            window: SegmentWindow {
                start_secs: s,
                end_secs: e,
            },
            explicit_start: true,
        }),
        (Some(s), None) if s > 0.0 => Some(ParsedWindow {
            window: SegmentWindow {
                start_secs: s,
                end_secs: f64::MAX,
            },
            explicit_start: true,
        }),
        _ => None,
    }
}

fn parse_introdb_app_window(obj_val: Option<&serde_json::Value>) -> Option<SegmentWindow> {
    parse_introdb_app_window_with_meta(obj_val).map(|p| p.window)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::get;
    use axum::Router;

    #[tokio::test]
    async fn fetches_and_merges_theintrodb_and_introdb_app() {
        let mock = Router::new()
            .route(
                "/v3/media",
                get(|| async {
                    r#"{"tmdb_id":1668,"type":"tv","season":1,"episode":1,"intro":[{"start_ms":null,"end_ms":44408}],"credits":[]}"#
                }),
            )
            .route(
                "/segments",
                get(|| async {
                    r#"{"imdb_id":"tt0108778","season":1,"episode":1,"intro":{"start_sec":1.5,"end_sec":42.0},"recap":null,"outro":{"start_sec":1325.0,"end_sec":1380.0}}"#
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });

        let client = IntroClient::new(Client::new(), AppCaches::new());
        let segs = client
            .get_segments_from_bases(
                &format!("http://127.0.0.1:{port}/v3/media"),
                &format!("http://127.0.0.1:{port}/segments"),
                1668,
                Some("tt0108778"),
                "tv",
                Some(1),
                Some(1),
            )
            .await;

        let intro = segs.intro.unwrap();
        assert_eq!(intro.start_secs, 0.0);
        assert!((intro.end_secs - 44.408).abs() < 0.01);
        let credits = segs.credits.unwrap();
        assert_eq!(credits.start_secs, 1325.0);
        assert_eq!(credits.end_secs, 1380.0);
        assert_eq!(segs.source, "TheIntroDB + IntroDB");
    }

    #[tokio::test]
    async fn prefers_explicit_cold_open_intro_and_respects_no_intro() {
        let mock = Router::new()
            .route(
                "/cold/v3/media",
                get(|| async {
                    r#"{"tmdb_id":1,"type":"tv","season":1,"episode":2,"intro":[{"start_ms":null,"end_ms":45000}],"credits":[]}"#
                }),
            )
            .route(
                "/cold/segments",
                get(|| async {
                    r#"{"imdb_id":"tt0000001","season":1,"episode":2,"intro":{"start_sec":22.5,"end_sec":68.0},"recap":null,"outro":null}"#
                }),
            )
            .route(
                "/nointro/v3/media",
                get(|| async { r#"{"tmdb_id":2,"type":"tv","season":1,"episode":1,"intro":[],"credits":[]}"# }),
            )
            .route(
                "/nointro/segments",
                get(|| async {
                    r#"{"imdb_id":"tt0000002","season":1,"episode":1,"no_intro":true,"intro":{"start_sec":0,"end_sec":30},"recap":null,"outro":null}"#
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });

        let client = IntroClient::new(Client::new(), AppCaches::new());
        let cold = client
            .get_segments_from_bases(
                &format!("http://127.0.0.1:{port}/cold/v3/media"),
                &format!("http://127.0.0.1:{port}/cold/segments"),
                1,
                Some("tt0000001"),
                "tv",
                Some(1),
                Some(2),
            )
            .await;
        let intro = cold.intro.unwrap();
        assert!((intro.start_secs - 22.5).abs() < 0.01);
        assert!((intro.end_secs - 68.0).abs() < 0.01);

        let none = client
            .get_segments_from_bases(
                &format!("http://127.0.0.1:{port}/nointro/v3/media"),
                &format!("http://127.0.0.1:{port}/nointro/segments"),
                2,
                Some("tt0000002"),
                "tv",
                Some(1),
                Some(1),
            )
            .await;
        assert!(none.intro.is_none());
    }
}
