use std::time::Duration;

use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::cache::AppCaches;
use crate::db::Database;
use crate::error::{AppError, AppResult};

const TMDB_BASE_URL: &str = "https://api.themoviedb.org/3";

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
}

impl TmdbClient {
    pub fn new(http: Client, db: Database, caches: AppCaches) -> Self {
        Self { http, db, caches }
    }

    fn resolve_api_key(&self) -> AppResult<String> {
        if let Some(key) = self.db.get_setting("tmdb_api_key")? {
            let trimmed = key.trim().to_string();
            if !trimmed.is_empty() {
                return Ok(trimmed);
            }
        }
        if let Ok(env_key) = std::env::var("TMDB_API_KEY") {
            let trimmed = env_key.trim().to_string();
            if !trimmed.is_empty() {
                return Ok(trimmed);
            }
        }
        Err(AppError::MissingTmdbKey)
    }

    async fn fetch_json(&self, path: &str, query_params: Vec<(&str, String)>) -> AppResult<Value> {
        let api_key = self.resolve_api_key()?;
        let cache_key = format!(
            "tmdb:{}:{}",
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
        let mut req = self.http.get(&url).timeout(Duration::from_secs(12));

        let is_bearer = api_key.starts_with("eyJ") || api_key.len() > 40;
        if is_bearer {
            req = req.bearer_auth(&api_key);
            if !query_params.is_empty() {
                req = req.query(&query_params);
            }
        } else {
            let mut params_with_key = Vec::with_capacity(query_params.len() + 1);
            params_with_key.push(("api_key", api_key));
            for (k, v) in &query_params {
                params_with_key.push((*k, v.clone()));
            }
            req = req.query(&params_with_key);
        }

        let resp = req.send().await?;
        let status = resp.status();
        let body: Value = resp.json().await?;

        if !status.is_success() {
            let message = body
                .get("status_message")
                .and_then(|v| v.as_str())
                .unwrap_or("TMDB request failed")
                .to_string();
            return Err(AppError::TmdbApi {
                status: status.as_u16(),
                message,
            });
        }

        self.caches.tmdb.insert(cache_key, body.clone()).await;
        Ok(body)
    }

    pub async fn get_home_feed(&self) -> AppResult<HomeFeed> {
        let (
            trending_res,
            popular_movies_res,
            top_rated_tv_res,
            action_res,
            scifi_res,
            comedy_res,
            thriller_res,
        ) = tokio::join!(
            self.fetch_json("/trending/all/day", vec![("language", "en-US".into())]),
            self.fetch_json("/movie/popular", vec![("language", "en-US".into()), ("page", "1".into())]),
            self.fetch_json("/tv/top_rated", vec![("language", "en-US".into()), ("page", "1".into())]),
            self.fetch_json("/discover/movie", vec![("with_genres", "28".into()), ("sort_by", "popularity.desc".into())]),
            self.fetch_json("/discover/movie", vec![("with_genres", "878".into()), ("sort_by", "popularity.desc".into())]),
            self.fetch_json("/discover/movie", vec![("with_genres", "35".into()), ("sort_by", "popularity.desc".into())]),
            self.fetch_json("/discover/movie", vec![("with_genres", "53".into()), ("sort_by", "popularity.desc".into())]),
        );

        let trending = parse_media_list(&trending_res?, None);
        let popular_movies = parse_media_list(&popular_movies_res?, Some("movie"));
        let top_rated_tv = parse_media_list(&top_rated_tv_res?, Some("tv"));
        let action_movies = parse_media_list(&action_res?, Some("movie"));
        let scifi_movies = parse_media_list(&scifi_res?, Some("movie"));
        let comedy_movies = parse_media_list(&comedy_res?, Some("movie"));
        let thriller_movies = parse_media_list(&thriller_res?, Some("movie"));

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
