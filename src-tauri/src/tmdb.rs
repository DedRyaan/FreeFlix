use std::collections::HashMap;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::cache::AppCaches;
use crate::db::Database;
use crate::error::{AppError, AppResult};

const TMDB_BASE_URL: &str = "https://api.themoviedb.org/3";
const CINEMETA_BASE_URL: &str = "https://v3-cinemeta.strem.io";
pub const SYNTHETIC_IMDB_OFFSET: u64 = 1_000_000_000;
const BUILTIN_TMDB_API_KEY: Option<&str> = option_env!("TMDB_API_KEY");

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaItem {
    pub id: u64,
    pub media_type: String,
    pub title: String,
    pub overview: String,
    pub poster_path: Option<String>,
    pub backdrop_path: Option<String>,
    pub release_date: Option<String>,
    pub vote_average: f64,
    pub genre_ids: Vec<u64>,
    pub popularity: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Genre {
    pub id: u64,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CastMember {
    pub id: u64,
    pub name: String,
    pub character: Option<String>,
    pub profile_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeasonSummary {
    pub id: u64,
    pub season_number: u32,
    pub name: String,
    pub episode_count: u32,
    pub poster_path: Option<String>,
    pub air_date: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeInfo {
    pub id: u64,
    pub episode_number: u32,
    pub season_number: u32,
    pub name: String,
    pub overview: String,
    pub still_path: Option<String>,
    pub air_date: Option<String>,
    pub runtime: Option<u32>,
    pub vote_average: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeasonDetails {
    pub id: u64,
    pub season_number: u32,
    pub name: String,
    pub overview: String,
    pub episodes: Vec<EpisodeInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaDetails {
    pub id: u64,
    pub media_type: String,
    pub title: String,
    pub tagline: Option<String>,
    pub overview: String,
    pub poster_path: Option<String>,
    pub backdrop_path: Option<String>,
    pub release_date: Option<String>,
    pub vote_average: f64,
    pub runtime: Option<u32>,
    pub status: Option<String>,
    pub genres: Vec<Genre>,
    pub cast: Vec<CastMember>,
    pub trailer_key: Option<String>,
    pub similar: Vec<MediaItem>,
    pub number_of_seasons: Option<u32>,
    pub seasons: Vec<SeasonSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeFeed {
    pub hero: Option<MediaDetails>,
    pub trending: Vec<MediaItem>,
    pub popular_movies: Vec<MediaItem>,
    pub top_rated_tv: Vec<MediaItem>,
    pub action_movies: Vec<MediaItem>,
    pub scifi_movies: Vec<MediaItem>,
    pub comedy_movies: Vec<MediaItem>,
    pub thriller_movies: Vec<MediaItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResponse {
    pub page: u32,
    pub total_pages: u32,
    pub total_results: u32,
    pub results: Vec<MediaItem>,
}

#[derive(Clone)]
pub struct TmdbClient {
    http: Client,
    db: Database,
    caches: AppCaches,
    imdb_map: Arc<RwLock<HashMap<u64, String>>>,
}

impl TmdbClient {
    pub fn new(http: Client, db: Database, caches: AppCaches) -> Self {
        Self {
            http,
            db,
            caches,
            imdb_map: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub fn has_builtin_key() -> bool {
        BUILTIN_TMDB_API_KEY
            .map(|k| !k.trim().is_empty())
            .unwrap_or(false)
    }

    fn resolve_api_key(&self) -> AppResult<String> {
        if let Some(key) = self.db.get_setting("tmdb_api_key")? {
            let cleaned = clean_api_key(&key);
            if !cleaned.is_empty() {
                return Ok(cleaned);
            }
        }
        if let Ok(env_key) = std::env::var("TMDB_API_KEY") {
            let cleaned = clean_api_key(&env_key);
            if !cleaned.is_empty() {
                return Ok(cleaned);
            }
        }
        if let Some(builtin) = BUILTIN_TMDB_API_KEY {
            let cleaned = clean_api_key(builtin);
            if !cleaned.is_empty() {
                return Ok(cleaned);
            }
        }
        Err(AppError::MissingTmdbKey)
    }

    fn register_imdb_id(&self, imdb_id: &str) -> Option<u64> {
        let digits = imdb_id.trim().strip_prefix("tt")?;
        let num = digits.parse::<u64>().ok()?;
        let synthetic = SYNTHETIC_IMDB_OFFSET.saturating_add(num);
        if let Ok(mut guard) = self.imdb_map.write() {
            guard.insert(synthetic, imdb_id.trim().to_string());
        }
        Some(synthetic)
    }

    fn lookup_imdb_for_id(&self, id: u64) -> Option<String> {
        if let Ok(guard) = self.imdb_map.read() {
            if let Some(imdb) = guard.get(&id) {
                return Some(imdb.clone());
            }
        }
        if id >= SYNTHETIC_IMDB_OFFSET {
            let num = id - SYNTHETIC_IMDB_OFFSET;
            return Some(format!("tt{num:07}"));
        }
        None
    }

    async fn fetch_cinemeta_json(&self, path: &str) -> AppResult<Value> {
        let cache_key = format!("cinemeta:{path}");
        if let Some(cached) = self.caches.tmdb.get(&cache_key).await {
            return Ok(cached);
        }
        let url = format!("{CINEMETA_BASE_URL}{path}");
        let resp = self
            .http
            .get(&url)
            .timeout(Duration::from_secs(12))
            .send()
            .await?;
        if !resp.status().is_success() {
            return Err(AppError::TmdbApi {
                status: resp.status().as_u16(),
                message: format!("Fallback catalog error (HTTP {})", resp.status().as_u16()),
            });
        }
        let body: Value = resp.json().await?;
        self.caches.tmdb.insert(cache_key, body.clone()).await;
        Ok(body)
    }

    fn parse_cinemeta_list(&self, json: &Value, default_mt: &str) -> Vec<MediaItem> {
        json.get("metas")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|m| {
                        let raw_id = m.get("imdb_id").or_else(|| m.get("id")).and_then(|v| v.as_str())?;
                        let id = self.register_imdb_id(raw_id)?;
                        let kind = m.get("type").and_then(|v| v.as_str()).unwrap_or(default_mt);
                        let media_type = if kind == "series" || kind == "tv" {
                            "tv".to_string()
                        } else {
                            "movie".to_string()
                        };
                        let title = m.get("name").and_then(|v| v.as_str())?.to_string();
                        let poster_path = m
                            .get("poster")
                            .and_then(|v| v.as_str())
                            .map(str::to_string);
                        let backdrop_path = m
                            .get("background")
                            .and_then(|v| v.as_str())
                            .map(str::to_string)
                            .or_else(|| poster_path.clone());
                        let vote_average = m
                            .get("imdbRating")
                            .and_then(|v| v.as_str().and_then(|s| s.parse::<f64>().ok()).or_else(|| v.as_f64()))
                            .unwrap_or(0.0);
                        let release_date = m
                            .get("releaseInfo")
                            .and_then(|v| v.as_str())
                            .map(|s| s.split('–').next().unwrap_or(s).trim().to_string())
                            .filter(|s| !s.is_empty());

                        Some(MediaItem {
                            id,
                            media_type,
                            title,
                            overview: m
                                .get("description")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                            poster_path,
                            backdrop_path,
                            release_date,
                            vote_average,
                            genre_ids: vec![],
                            popularity: vote_average * 10.0,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    async fn fetch_json(&self, path: &str, query_params: Vec<(&str, String)>) -> AppResult<Value> {
        let api_key = self.resolve_api_key()?;
        let key_fp = api_key_fingerprint(&api_key);
        let cache_key = format!(
            "tmdb:{}:{}:{}",
            key_fp,
            path,
            query_params
                .iter()
                .map(|(k, v)| format!("{k}={v}"))
                .collect::<Vec<_>>()
                .join("&")
        );

        if let Some(cached) = self.caches.tmdb.get(&cache_key).await {
            return Ok(cached);
        }

        let url = format!("{TMDB_BASE_URL}{path}");
        let is_bearer = api_key.starts_with("eyJ") || api_key.len() > 40;
        let backoffs_ms = [0u64, 250, 650];
        let mut last_err: Option<AppError> = None;

        for (attempt, delay_ms) in backoffs_ms.iter().enumerate() {
            if *delay_ms > 0 {
                tokio::time::sleep(Duration::from_millis(*delay_ms)).await;
            }
            let mut req = self.http.get(&url).timeout(Duration::from_secs(12));
            if is_bearer {
                req = req.bearer_auth(&api_key);
                if !query_params.is_empty() {
                    req = req.query(&query_params);
                }
            } else {
                let mut params_with_key = Vec::with_capacity(query_params.len() + 1);
                params_with_key.push(("api_key", api_key.clone()));
                for (k, v) in &query_params {
                    params_with_key.push((*k, v.clone()));
                }
                req = req.query(&params_with_key);
            }

            let resp = match req.send().await {
                Ok(r) => r,
                Err(e) => {
                    tracing::warn!("TMDB {} attempt {} transport error: {}", path, attempt + 1, e);
                    last_err = Some(AppError::from(e));
                    continue;
                }
            };
            let status = resp.status();
            let body: Value = match resp.json().await {
                Ok(v) => v,
                Err(e) => {
                    tracing::warn!("TMDB {} attempt {} body error: {}", path, attempt + 1, e);
                    last_err = Some(AppError::from(e));
                    continue;
                }
            };

            if !status.is_success() {
                let message = body
                    .get("status_message")
                    .and_then(|v| v.as_str())
                    .unwrap_or("TMDB request failed")
                    .to_string();
                let err = AppError::TmdbApi {
                    status: status.as_u16(),
                    message,
                };
                if status.is_server_error() || status.as_u16() == 429 {
                    tracing::warn!("TMDB {} attempt {} HTTP {}: {}", path, attempt + 1, status.as_u16(), err);
                    last_err = Some(err);
                    continue;
                }
                return Err(err);
            }

            self.caches.tmdb.insert(cache_key, body.clone()).await;
            return Ok(body);
        }

        Err(last_err.unwrap_or_else(|| AppError::Internal(format!("TMDB request failed for {path}"))))
    }

    pub async fn get_home_feed(&self) -> AppResult<HomeFeed> {
        if self.resolve_api_key().is_err() {
            return self.get_cinemeta_home_feed().await;
        }
        // Warm the single HTTP/2 connection with trending first so Android doesn't drop 7 parallel cold TLS handshakes
        let trending_res = self
            .fetch_json("/trending/all/day", vec![("language", "en-US".into())])
            .await;

        if let Err(AppError::TmdbApi { status: 401 | 403, message }) = &trending_res {
            return Err(AppError::TmdbApi {
                status: 401,
                message: message.clone(),
            });
        }

        let (popular_movies_res, top_rated_tv_res, action_res) = tokio::join!(
            self.fetch_json("/movie/popular", vec![("language", "en-US".into()), ("page", "1".into())]),
            self.fetch_json("/tv/top_rated", vec![("language", "en-US".into()), ("page", "1".into())]),
            self.fetch_json("/discover/movie", vec![("with_genres", "28".into()), ("sort_by", "popularity.desc".into())]),
        );

        let (scifi_res, comedy_res, thriller_res) = tokio::join!(
            self.fetch_json("/discover/movie", vec![("with_genres", "878".into()), ("sort_by", "popularity.desc".into())]),
            self.fetch_json("/discover/movie", vec![("with_genres", "35".into()), ("sort_by", "popularity.desc".into())]),
            self.fetch_json("/discover/movie", vec![("with_genres", "53".into()), ("sort_by", "popularity.desc".into())]),
        );

        let first_err = [
            &trending_res,
            &popular_movies_res,
            &top_rated_tv_res,
            &action_res,
            &scifi_res,
            &comedy_res,
            &thriller_res,
        ]
        .into_iter()
        .find_map(|r| r.as_ref().err())
        .map(|e| e.to_string());

        let trending = trending_res
            .ok()
            .map(|v| parse_media_list(&v, None))
            .unwrap_or_default();
        let popular_movies = popular_movies_res
            .ok()
            .map(|v| parse_media_list(&v, Some("movie")))
            .unwrap_or_default();
        let top_rated_tv = top_rated_tv_res
            .ok()
            .map(|v| parse_media_list(&v, Some("tv")))
            .unwrap_or_default();
        let action_movies = action_res
            .ok()
            .map(|v| parse_media_list(&v, Some("movie")))
            .unwrap_or_default();
        let scifi_movies = scifi_res
            .ok()
            .map(|v| parse_media_list(&v, Some("movie")))
            .unwrap_or_default();
        let comedy_movies = comedy_res
            .ok()
            .map(|v| parse_media_list(&v, Some("movie")))
            .unwrap_or_default();
        let thriller_movies = thriller_res
            .ok()
            .map(|v| parse_media_list(&v, Some("movie")))
            .unwrap_or_default();

        if trending.is_empty()
            && popular_movies.is_empty()
            && top_rated_tv.is_empty()
            && action_movies.is_empty()
            && scifi_movies.is_empty()
            && comedy_movies.is_empty()
            && thriller_movies.is_empty()
        {
            if let Some(msg) = first_err {
                return Err(AppError::Internal(msg));
            }
        }

        let hero = if let Some(first) = trending.iter().find(|i| i.backdrop_path.is_some()) {
            self.get_details(first.id, &first.media_type).await.ok()
        } else {
            None
        };

        Ok(HomeFeed {
            hero,
            trending,
            popular_movies,
            top_rated_tv,
            action_movies,
            scifi_movies,
            comedy_movies,
            thriller_movies,
        })
    }

    async fn get_cinemeta_home_feed(&self) -> AppResult<HomeFeed> {
        let (movies_res, tv_res, action_res, scifi_res, comedy_res, thriller_res) = tokio::join!(
            self.fetch_cinemeta_json("/catalog/movie/top.json"),
            self.fetch_cinemeta_json("/catalog/series/top.json"),
            self.fetch_cinemeta_json("/catalog/movie/top/genre=Action.json"),
            self.fetch_cinemeta_json("/catalog/movie/top/genre=Sci-Fi.json"),
            self.fetch_cinemeta_json("/catalog/movie/top/genre=Comedy.json"),
            self.fetch_cinemeta_json("/catalog/movie/top/genre=Thriller.json"),
        );

        let popular_movies = movies_res
            .map(|j| self.parse_cinemeta_list(&j, "movie"))
            .unwrap_or_default();
        let top_rated_tv = tv_res
            .map(|j| self.parse_cinemeta_list(&j, "tv"))
            .unwrap_or_default();
        let action_movies = action_res
            .map(|j| self.parse_cinemeta_list(&j, "movie"))
            .unwrap_or_default();
        let scifi_movies = scifi_res
            .map(|j| self.parse_cinemeta_list(&j, "movie"))
            .unwrap_or_default();
        let comedy_movies = comedy_res
            .map(|j| self.parse_cinemeta_list(&j, "movie"))
            .unwrap_or_default();
        let thriller_movies = thriller_res
            .map(|j| self.parse_cinemeta_list(&j, "movie"))
            .unwrap_or_default();

        let mut trending = Vec::new();
        for (i, m) in popular_movies.iter().take(10).enumerate() {
            trending.push(m.clone());
            if let Some(t) = top_rated_tv.get(i) {
                trending.push(t.clone());
            }
        }

        let hero = if let Some(first) = trending.first() {
            self.get_details(first.id, &first.media_type).await.ok()
        } else {
            None
        };

        Ok(HomeFeed {
            hero,
            trending,
            popular_movies,
            top_rated_tv,
            action_movies,
            scifi_movies,
            comedy_movies,
            thriller_movies,
        })
    }

    pub async fn search(
        &self,
        query: &str,
        page: u32,
        media_type: Option<&str>,
        year: Option<u32>,
    ) -> AppResult<SearchResponse> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(SearchResponse {
                page: 1,
                total_pages: 1,
                total_results: 0,
                results: vec![],
            });
        }

        if self.resolve_api_key().is_err() {
            return self.cinemeta_search(trimmed, media_type, year).await;
        }

        let path = match media_type {
            Some("movie") => "/search/movie",
            Some("tv") => "/search/tv",
            _ => "/search/multi",
        };

        let mut params = vec![
            ("query", trimmed.to_string()),
            ("page", page.max(1).to_string()),
            ("include_adult", "false".into()),
            ("language", "en-US".into()),
        ];

        if let Some(y) = year {
            if media_type == Some("tv") {
                params.push(("first_air_date_year", y.to_string()));
            } else {
                params.push(("year", y.to_string()));
            }
        }

        let json = self.fetch_json(path, params).await?;
        let forced_type = match media_type {
            Some("movie") => Some("movie"),
            Some("tv") => Some("tv"),
            _ => None,
        };

        let mut results = parse_media_list(&json, forced_type);
        if let Some(y) = year {
            if media_type.is_none() {
                let y_str = y.to_string();
                results.retain(|item| {
                    item.release_date
                        .as_deref()
                        .map(|d| d.starts_with(&y_str))
                        .unwrap_or(false)
                });
            }
        }

        Ok(SearchResponse {
            page: json.get("page").and_then(|v| v.as_u64()).unwrap_or(1) as u32,
            total_pages: json.get("total_pages").and_then(|v| v.as_u64()).unwrap_or(1) as u32,
            total_results: json.get("total_results").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
            results,
        })
    }

    pub async fn discover(
        &self,
        media_type: &str,
        genre_id: Option<u64>,
        year: Option<u32>,
        page: u32,
    ) -> AppResult<SearchResponse> {
        if self.resolve_api_key().is_err() {
            return self.cinemeta_discover(media_type, genre_id, year).await;
        }
        let mt = if media_type == "tv" { "tv" } else { "movie" };
        let path = format!("/discover/{mt}");
        let mut params = vec![
            ("language", "en-US".into()),
            ("sort_by", "popularity.desc".into()),
            ("page", page.max(1).to_string()),
        ];
        if let Some(gid) = genre_id {
            params.push(("with_genres", gid.to_string()));
        }
        if let Some(y) = year {
            if mt == "tv" {
                params.push(("first_air_date_year", y.to_string()));
            } else {
                params.push(("primary_release_year", y.to_string()));
            }
        }

        let json = self.fetch_json(&path, params).await?;
        Ok(SearchResponse {
            page: json.get("page").and_then(|v| v.as_u64()).unwrap_or(1) as u32,
            total_pages: json.get("total_pages").and_then(|v| v.as_u64()).unwrap_or(1) as u32,
            total_results: json.get("total_results").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
            results: parse_media_list(&json, Some(mt)),
        })
    }

    pub async fn get_genres(&self, media_type: &str) -> AppResult<Vec<Genre>> {
        if self.resolve_api_key().is_err() {
            return Ok(vec![
                Genre { id: 28, name: "Action".into() },
                Genre { id: 12, name: "Adventure".into() },
                Genre { id: 16, name: "Animation".into() },
                Genre { id: 35, name: "Comedy".into() },
                Genre { id: 80, name: "Crime".into() },
                Genre { id: 18, name: "Drama".into() },
                Genre { id: 14, name: "Fantasy".into() },
                Genre { id: 27, name: "Horror".into() },
                Genre { id: 9648, name: "Mystery".into() },
                Genre { id: 878, name: "Sci-Fi".into() },
                Genre { id: 53, name: "Thriller".into() },
            ]);
        }
        let mt = if media_type == "tv" { "tv" } else { "movie" };
        let json = self
            .fetch_json(&format!("/genre/{mt}/list"), vec![("language", "en-US".into())])
            .await?;

        let genres = json
            .get("genres")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|g| {
                        Some(Genre {
                            id: g.get("id")?.as_u64()?,
                            name: g.get("name")?.as_str()?.to_string(),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

        Ok(genres)
    }

    pub async fn get_details(&self, tmdb_id: u64, media_type: &str) -> AppResult<MediaDetails> {
        if tmdb_id >= SYNTHETIC_IMDB_OFFSET || self.resolve_api_key().is_err() {
            return self.get_cinemeta_details(tmdb_id, media_type).await;
        }
        let mt = match media_type {
            "movie" | "tv" => media_type,
            other => {
                return Err(AppError::InvalidInput(format!(
                    "Invalid media_type '{other}'"
                )))
            }
        };

        let json = self
            .fetch_json(
                &format!("/{mt}/{tmdb_id}"),
                vec![
                    ("language", "en-US".into()),
                    ("append_to_response", "credits,videos,similar".into()),
                ],
            )
            .await?;

        let title = json
            .get("title")
            .or_else(|| json.get("name"))
            .and_then(|v| v.as_str())
            .unwrap_or("Untitled")
            .to_string();

        let release_date = json
            .get("release_date")
            .or_else(|| json.get("first_air_date"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());

        let runtime = json
            .get("runtime")
            .and_then(|v| v.as_u64())
            .or_else(|| {
                json.get("episode_run_time")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| arr.first())
                    .and_then(|v| v.as_u64())
            })
            .map(|v| v as u32);

        let genres = json
            .get("genres")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|g| {
                        Some(Genre {
                            id: g.get("id")?.as_u64()?,
                            name: g.get("name")?.as_str()?.to_string(),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

        let cast = json
            .get("credits")
            .and_then(|c| c.get("cast"))
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .take(12)
                    .filter_map(|c| {
                        Some(CastMember {
                            id: c.get("id")?.as_u64()?,
                            name: c.get("name")?.as_str()?.to_string(),
                            character: c
                                .get("character")
                                .and_then(|v| v.as_str())
                                .map(str::to_string),
                            profile_path: c
                                .get("profile_path")
                                .and_then(|v| v.as_str())
                                .map(str::to_string),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

        let trailer_key = json
            .get("videos")
            .and_then(|v| v.get("results"))
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                arr.iter()
                    .find(|v| {
                        v.get("site").and_then(|s| s.as_str()) == Some("YouTube")
                            && v.get("type").and_then(|t| t.as_str()) == Some("Trailer")
                    })
                    .or_else(|| {
                        arr.iter()
                            .find(|v| v.get("site").and_then(|s| s.as_str()) == Some("YouTube"))
                    })
                    .and_then(|v| v.get("key"))
                    .and_then(|k| k.as_str())
                    .map(str::to_string)
            });

        let similar = json
            .get("similar")
            .map(|sim| parse_media_list(sim, Some(mt)).into_iter().take(12).collect())
            .unwrap_or_default();

        let seasons = json
            .get("seasons")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|s| {
                        let season_num = s.get("season_number")?.as_u64()? as u32;
                        if season_num == 0 {
                            return None;
                        }
                        Some(SeasonSummary {
                            id: s.get("id")?.as_u64()?,
                            season_number: season_num,
                            name: s
                                .get("name")
                                .and_then(|v| v.as_str())
                                .unwrap_or("Season")
                                .to_string(),
                            episode_count: s
                                .get("episode_count")
                                .and_then(|v| v.as_u64())
                                .unwrap_or(0) as u32,
                            poster_path: s
                                .get("poster_path")
                                .and_then(|v| v.as_str())
                                .map(str::to_string),
                            air_date: s
                                .get("air_date")
                                .and_then(|v| v.as_str())
                                .map(str::to_string),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

        Ok(MediaDetails {
            id: json.get("id").and_then(|v| v.as_u64()).unwrap_or(tmdb_id),
            media_type: mt.to_string(),
            title,
            tagline: json
                .get("tagline")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            overview: json
                .get("overview")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            poster_path: json
                .get("poster_path")
                .and_then(|v| v.as_str())
                .map(str::to_string),
            backdrop_path: json
                .get("backdrop_path")
                .and_then(|v| v.as_str())
                .map(str::to_string),
            release_date,
            vote_average: json
                .get("vote_average")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0),
            runtime,
            status: json
                .get("status")
                .and_then(|v| v.as_str())
                .map(str::to_string),
            genres,
            cast,
            trailer_key,
            similar,
            number_of_seasons: json
                .get("number_of_seasons")
                .and_then(|v| v.as_u64())
                .map(|v| v as u32),
            seasons,
        })
    }

    pub async fn get_season_details(
        &self,
        tmdb_id: u64,
        season_number: u32,
    ) -> AppResult<SeasonDetails> {
        if tmdb_id >= SYNTHETIC_IMDB_OFFSET || self.resolve_api_key().is_err() {
            return self.get_cinemeta_season_details(tmdb_id, season_number).await;
        }
        let json = self
            .fetch_json(
                &format!("/tv/{tmdb_id}/season/{season_number}"),
                vec![("language", "en-US".into())],
            )
            .await?;

        let episodes = json
            .get("episodes")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|e| {
                        Some(EpisodeInfo {
                            id: e.get("id")?.as_u64()?,
                            episode_number: e.get("episode_number")?.as_u64()? as u32,
                            season_number: e
                                .get("season_number")
                                .and_then(|v| v.as_u64())
                                .unwrap_or(season_number as u64)
                                as u32,
                            name: e
                                .get("name")
                                .and_then(|v| v.as_str())
                                .unwrap_or("Episode")
                                .to_string(),
                            overview: e
                                .get("overview")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                            still_path: e
                                .get("still_path")
                                .and_then(|v| v.as_str())
                                .map(str::to_string),
                            air_date: e
                                .get("air_date")
                                .and_then(|v| v.as_str())
                                .map(str::to_string),
                            runtime: e.get("runtime").and_then(|v| v.as_u64()).map(|v| v as u32),
                            vote_average: e
                                .get("vote_average")
                                .and_then(|v| v.as_f64())
                                .unwrap_or(0.0),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

        Ok(SeasonDetails {
            id: json.get("id").and_then(|v| v.as_u64()).unwrap_or(0),
            season_number,
            name: json
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("Season")
                .to_string(),
            overview: json
                .get("overview")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            episodes,
        })
    }

    pub async fn get_imdb_id(&self, tmdb_id: u64, media_type: &str) -> Option<String> {
        if let Some(imdb) = self.lookup_imdb_for_id(tmdb_id) {
            return Some(imdb);
        }
        let mt = if media_type == "tv" { "tv" } else { "movie" };
        let json = self
            .fetch_json(&format!("/{mt}/{tmdb_id}/external_ids"), vec![])
            .await
            .ok()?;
        json.get("imdb_id")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    }

    async fn cinemeta_search(
        &self,
        query: &str,
        media_type: Option<&str>,
        year: Option<u32>,
    ) -> AppResult<SearchResponse> {
        let encoded = url::form_urlencoded::byte_serialize(query.as_bytes()).collect::<String>();
        let mut results = Vec::new();
        if media_type != Some("tv") {
            if let Ok(j) = self
                .fetch_cinemeta_json(&format!("/catalog/movie/top/search={encoded}.json"))
                .await
            {
                results.extend(self.parse_cinemeta_list(&j, "movie"));
            }
        }
        if media_type != Some("movie") {
            if let Ok(j) = self
                .fetch_cinemeta_json(&format!("/catalog/series/top/search={encoded}.json"))
                .await
            {
                results.extend(self.parse_cinemeta_list(&j, "tv"));
            }
        }
        if let Some(y) = year {
            let y_str = y.to_string();
            results.retain(|r| {
                r.release_date
                    .as_deref()
                    .map(|d| d.starts_with(&y_str))
                    .unwrap_or(false)
            });
        }
        let total = results.len() as u32;
        Ok(SearchResponse {
            page: 1,
            total_pages: 1,
            total_results: total,
            results,
        })
    }

    async fn cinemeta_discover(
        &self,
        media_type: &str,
        genre_id: Option<u64>,
        year: Option<u32>,
    ) -> AppResult<SearchResponse> {
        let kind = if media_type == "tv" { "series" } else { "movie" };
        let mt = if media_type == "tv" { "tv" } else { "movie" };
        let genre_name = match genre_id {
            Some(28) => Some("Action"),
            Some(12) => Some("Adventure"),
            Some(16) => Some("Animation"),
            Some(35) => Some("Comedy"),
            Some(80) => Some("Crime"),
            Some(18) => Some("Drama"),
            Some(14) => Some("Fantasy"),
            Some(27) => Some("Horror"),
            Some(9648) => Some("Mystery"),
            Some(878) => Some("Sci-Fi"),
            Some(53) => Some("Thriller"),
            _ => None,
        };
        let path = if let Some(g) = genre_name {
            format!("/catalog/{kind}/top/genre={g}.json")
        } else {
            format!("/catalog/{kind}/top.json")
        };
        let json = self.fetch_cinemeta_json(&path).await?;
        let mut results = self.parse_cinemeta_list(&json, mt);
        if let Some(y) = year {
            let y_str = y.to_string();
            results.retain(|r| {
                r.release_date
                    .as_deref()
                    .map(|d| d.starts_with(&y_str))
                    .unwrap_or(false)
            });
        }
        let total = results.len() as u32;
        Ok(SearchResponse {
            page: 1,
            total_pages: 1,
            total_results: total,
            results,
        })
    }

    async fn get_cinemeta_details(
        &self,
        tmdb_id: u64,
        media_type: &str,
    ) -> AppResult<MediaDetails> {
        let imdb_id = self
            .lookup_imdb_for_id(tmdb_id)
            .ok_or(AppError::MissingTmdbKey)?;
        let kind = if media_type == "tv" { "series" } else { "movie" };
        let mt = if media_type == "tv" { "tv" } else { "movie" };
        let json = self
            .fetch_cinemeta_json(&format!("/meta/{kind}/{imdb_id}.json"))
            .await?;
        let meta = json
            .get("meta")
            .ok_or_else(|| AppError::NotFound("Metadata not found".into()))?;

        let title = meta
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("Untitled")
            .to_string();
        let genres = meta
            .get("genres")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .enumerate()
                    .filter_map(|(idx, g)| {
                        Some(Genre {
                            id: idx as u64 + 1,
                            name: g.as_str()?.to_string(),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let cast = meta
            .get("cast")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .take(12)
                    .enumerate()
                    .filter_map(|(idx, c)| {
                        Some(CastMember {
                            id: idx as u64 + 1,
                            name: c.as_str()?.to_string(),
                            character: None,
                            profile_path: None,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

        let mut season_counts: HashMap<u32, u32> = HashMap::new();
        if let Some(videos) = meta.get("videos").and_then(|v| v.as_array()) {
            for ep in videos {
                if let Some(sn) = ep.get("season").and_then(|v| v.as_u64()) {
                    if sn > 0 {
                        *season_counts.entry(sn as u32).or_insert(0) += 1;
                    }
                }
            }
        }
        let mut season_nums: Vec<u32> = season_counts.keys().copied().collect();
        season_nums.sort_unstable();
        let seasons: Vec<SeasonSummary> = season_nums
            .iter()
            .map(|sn| SeasonSummary {
                id: *sn as u64,
                season_number: *sn,
                name: format!("Season {sn}"),
                episode_count: season_counts.get(sn).copied().unwrap_or(0),
                poster_path: None,
                air_date: None,
            })
            .collect();

        let poster_path = meta
            .get("poster")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let backdrop_path = meta
            .get("background")
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .or_else(|| poster_path.clone());
        let vote_average = meta
            .get("imdbRating")
            .and_then(|v| v.as_str().and_then(|s| s.parse::<f64>().ok()).or_else(|| v.as_f64()))
            .unwrap_or(0.0);

        Ok(MediaDetails {
            id: tmdb_id,
            media_type: mt.to_string(),
            title,
            tagline: None,
            overview: meta
                .get("description")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            poster_path,
            backdrop_path,
            release_date: meta
                .get("releaseInfo")
                .and_then(|v| v.as_str())
                .map(str::to_string),
            vote_average,
            runtime: None,
            status: None,
            genres,
            cast,
            trailer_key: None,
            similar: vec![],
            number_of_seasons: if mt == "tv" {
                Some(seasons.len() as u32)
            } else {
                None
            },
            seasons,
        })
    }

    async fn get_cinemeta_season_details(
        &self,
        tmdb_id: u64,
        season_number: u32,
    ) -> AppResult<SeasonDetails> {
        let imdb_id = self
            .lookup_imdb_for_id(tmdb_id)
            .ok_or(AppError::MissingTmdbKey)?;
        let json = self
            .fetch_cinemeta_json(&format!("/meta/series/{imdb_id}.json"))
            .await?;
        let videos = json
            .get("meta")
            .and_then(|m| m.get("videos"))
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let mut episodes: Vec<EpisodeInfo> = videos
            .iter()
            .filter_map(|ep| {
                let sn = ep.get("season")?.as_u64()? as u32;
                if sn != season_number {
                    return None;
                }
                let en = ep.get("episode").or_else(|| ep.get("number"))?.as_u64()? as u32;
                Some(EpisodeInfo {
                    id: (sn as u64) * 10000 + en as u64,
                    episode_number: en,
                    season_number: sn,
                    name: ep
                        .get("title")
                        .or_else(|| ep.get("name"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("Episode")
                        .to_string(),
                    overview: ep
                        .get("overview")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    still_path: ep
                        .get("thumbnail")
                        .and_then(|v| v.as_str())
                        .map(str::to_string),
                    air_date: ep
                        .get("released")
                        .and_then(|v| v.as_str())
                        .map(|s| s.chars().take(10).collect()),
                    runtime: None,
                    vote_average: 0.0,
                })
            })
            .collect();
        episodes.sort_by_key(|e| e.episode_number);

        Ok(SeasonDetails {
            id: season_number as u64,
            season_number,
            name: format!("Season {season_number}"),
            overview: String::new(),
            episodes,
        })
    }
}

fn parse_media_list(json: &Value, forced_media_type: Option<&str>) -> Vec<MediaItem> {
    json.get("results")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let media_type = forced_media_type
                        .map(str::to_string)
                        .or_else(|| {
                            item.get("media_type")
                                .and_then(|v| v.as_str())
                                .map(str::to_string)
                        })?;

                    if media_type != "movie" && media_type != "tv" {
                        return None;
                    }

                    let title = item
                        .get("title")
                        .or_else(|| item.get("name"))
                        .and_then(|v| v.as_str())?
                        .to_string();

                    let genre_ids = item
                        .get("genre_ids")
                        .and_then(|v| v.as_array())
                        .map(|g| g.iter().filter_map(|id| id.as_u64()).collect())
                        .unwrap_or_default();

                    Some(MediaItem {
                        id: item.get("id")?.as_u64()?,
                        media_type,
                        title,
                        overview: item
                            .get("overview")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        poster_path: item
                            .get("poster_path")
                            .and_then(|v| v.as_str())
                            .map(str::to_string),
                        backdrop_path: item
                            .get("backdrop_path")
                            .and_then(|v| v.as_str())
                            .map(str::to_string),
                        release_date: item
                            .get("release_date")
                            .or_else(|| item.get("first_air_date"))
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty())
                            .map(str::to_string),
                        vote_average: item
                            .get("vote_average")
                            .and_then(|v| v.as_f64())
                            .unwrap_or(0.0),
                        genre_ids,
                        popularity: item
                            .get("popularity")
                            .and_then(|v| v.as_f64())
                            .unwrap_or(0.0),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn clean_api_key(raw: &str) -> String {
    let mut s = raw.trim();
    if (s.starts_with('"') && s.ends_with('"')) || (s.starts_with('\'') && s.ends_with('\'')) {
        if s.len() >= 2 {
            s = s[1..s.len() - 1].trim();
        }
    }
    if s.len() >= 7 && s[..7].eq_ignore_ascii_case("bearer ") {
        s = s[7..].trim();
    }
    s.to_string()
}

pub(crate) fn api_key_fingerprint(key: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in key.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_quotes_and_bearer_prefix_from_mobile_paste() {
        assert_eq!(clean_api_key("  \"Bearer eyJhbGciOiJIUzI1NiJ9.abc\"  "), "eyJhbGciOiJIUzI1NiJ9.abc");
        assert_eq!(clean_api_key("'1234567890abcdef'"), "1234567890abcdef");
        assert_eq!(clean_api_key("bearer  token_val"), "token_val");
    }

    #[test]
    fn key_fingerprint_separates_distinct_keys() {
        let a = api_key_fingerprint("key_one");
        let b = api_key_fingerprint("key_two");
        assert_ne!(a, b);
        assert_eq!(a, api_key_fingerprint("key_one"));
    }
}
