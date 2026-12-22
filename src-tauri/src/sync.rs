use serde::{Deserialize, Serialize};
use reqwest::Client;
use std::time::Duration;

use crate::db::{Database, SyncHistoryRow, SyncProgressRow, SyncWatchlistRow};
use crate::error::{AppError, AppResult};

pub const DEFAULT_SUPABASE_URL: &str = "https://quxxbbkbgbnehxtlrkfz.supabase.co";
pub const DEFAULT_SUPABASE_PUBLISHABLE_KEY: &str = "sb_publishable_LX5ev-X9K1V0eFzUtsjthA_Bv6QEuaz";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    pub synced_at: i64,
    pub pushed_progress: usize,
    pub pulled_progress: usize,
    pub pushed_watchlist: usize,
    pub pulled_watchlist: usize,
    pub pushed_history: usize,
    pub pulled_history: usize,
}

#[derive(Debug, Serialize)]
struct RpcPayload<'a> {
    p_sync_code: &'a str,
    p_progress: &'a [SyncProgressRow],
    p_watchlist: &'a [SyncWatchlistRow],
    p_history: &'a [SyncHistoryRow],
    p_since: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RpcResponse {
    server_time: i64,
    #[serde(default)]
    progress: Vec<SyncProgressRow>,
    #[serde(default)]
    watchlist: Vec<SyncWatchlistRow>,
    #[serde(default)]
    history: Vec<SyncHistoryRow>,
}

#[derive(Clone)]
pub struct SyncClient {
    http: Client,
    db: Database,
}

impl SyncClient {
    pub fn new(http: Client, db: Database) -> Self {
        Self { http, db }
    }

    pub fn is_configured(&self) -> bool {
        self.db
            .get_setting("sync_code")
            .ok()
            .flatten()
            .map(|s| s.trim().len() >= 12)
            .unwrap_or(false)
    }

    fn resolve_config(&self) -> AppResult<Option<(String, String, String, i64)>> {
        let sync_code = self
            .db
            .get_setting("sync_code")?
            .unwrap_or_default()
            .trim()
            .to_string();
        if sync_code.is_empty() {
            return Ok(None);
        }
        if sync_code.chars().count() < 12 || sync_code.chars().count() > 128 {
            return Err(AppError::InvalidInput(
                "Sync code must be between 12 and 128 characters.".into(),
            ));
        }

        let url = self
            .db
            .get_setting("sync_supabase_url")?
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| DEFAULT_SUPABASE_URL.to_string());

        let api_key = self
            .db
            .get_setting("sync_supabase_key")?
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| DEFAULT_SUPABASE_PUBLISHABLE_KEY.to_string());

        let last_at = self
            .db
            .get_setting("sync_last_at")?
            .and_then(|s| s.trim().parse::<i64>().ok())
            .unwrap_or(0);

        Ok(Some((sync_code, url, api_key, last_at)))
    }

    pub async fn sync_now(&self, force_full: bool) -> AppResult<Option<SyncResult>> {
        let Some((sync_code, base_url, api_key, last_at)) = self.resolve_config()? else {
            return Ok(None);
        };

        let since = if force_full { 0 } else { (last_at - 10).max(0) };
        let db = self.db.clone();
        let (local_progress, local_watchlist, local_history) = tokio::task::spawn_blocking(move || {
            let p = db.export_progress_since(since, 500)?;
            let w = db.export_watchlist_since(since, 500)?;
            let h = db.export_history_since(since, 200)?;
            Ok::<_, AppError>((p, w, h))
        })
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

        let pushed_progress = local_progress.len();
        let pushed_watchlist = local_watchlist.len();
        let pushed_history = local_history.len();

        let endpoint = format!("{base_url}/rest/v1/rpc/freeflix_push_and_pull");
        let payload = RpcPayload {
            p_sync_code: &sync_code,
            p_progress: &local_progress,
            p_watchlist: &local_watchlist,
            p_history: &local_history,
            p_since: since,
        };

        let resp = self
            .http
            .post(&endpoint)
            .header("apikey", &api_key)
            .bearer_auth(&api_key)
            .json(&payload)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| AppError::Internal(format!("Cloud sync request failed: {e}")))?;

        let status = resp.status();
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(AppError::Internal(format!(
                "Cloud sync returned HTTP {}: {}",
                status.as_u16(),
                body.chars().take(240).collect::<String>()
            )));
        }

        let rpc_res: RpcResponse = resp
            .json()
            .await
            .map_err(|e| AppError::Internal(format!("Invalid cloud sync response: {e}")))?;

        let pulled_progress = rpc_res.progress.len();
        let pulled_watchlist = rpc_res.watchlist.len();
        let pulled_history = rpc_res.history.len();
        let server_time = rpc_res.server_time;

        let db = self.db.clone();
        let progress_rows = rpc_res.progress;
        let watchlist_rows = rpc_res.watchlist;
        let history_rows = rpc_res.history;
        tokio::task::spawn_blocking(move || {
            db.merge_sync_progress(&progress_rows)?;
            db.merge_sync_watchlist(&watchlist_rows)?;
            db.merge_sync_history(&history_rows)?;
            db.set_setting("sync_last_at", &server_time.to_string())?;
            Ok::<_, AppError>(())
        })
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

        Ok(Some(SyncResult {
            synced_at: server_time,
            pushed_progress,
            pulled_progress,
            pushed_watchlist,
            pulled_watchlist,
            pushed_history,
            pulled_history,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{routing::post, Json, Router};
    use serde_json::json;

    #[tokio::test]
    async fn sync_client_pushes_and_merges_remote_rows() {
        let db = Database::open_in_memory().unwrap();
        db.set_setting("sync_code", "test-sync-passphrase-12345").unwrap();

        let mock = Router::new().route(
            "/rest/v1/rpc/freeflix_push_and_pull",
            post(|Json(body): Json<serde_json::Value>| async move {
                assert_eq!(body["p_sync_code"], "test-sync-passphrase-12345");
                Json(json!({
                    "serverTime": 1800000000,
                    "progress": [{
                        "tmdbId": 1668,
                        "mediaType": "tv",
                        "season": 1,
                        "episode": 2,
                        "positionSecs": 420.0,
                        "durationSecs": 1350.0,
                        "updatedAt": 1799999990,
                        "completed": false,
                        "deleted": false,
                        "title": "Friends",
                        "posterPath": "/f.jpg",
                        "backdropPath": "/fb.jpg",
                        "episodeTitle": "The One with the Sonogram"
                    }],
                    "watchlist": [{
                        "tmdbId": 550,
                        "mediaType": "movie",
                        "title": "Fight Club",
                        "posterPath": "/fc.jpg",
                        "backdropPath": null,
                        "voteAverage": 8.4,
                        "releaseDate": "1999-10-15",
                        "addedAt": 1799999900,
                        "updatedAt": 1799999950,
                        "deleted": false
                    }],
                    "history": [{
                        "tmdbId": 1668,
                        "mediaType": "tv",
                        "season": 1,
                        "episode": 2,
                        "watchedAt": 1799999990
                    }]
                }))
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });

        db.set_setting("sync_supabase_url", &format!("http://127.0.0.1:{port}"))
            .unwrap();
        let client = SyncClient::new(Client::new(), db.clone());
        let res = client.sync_now(true).await.unwrap().unwrap();
        assert_eq!(res.pulled_progress, 1);
        assert_eq!(res.pulled_watchlist, 1);
        assert_eq!(res.pulled_history, 1);

        let cw = db.list_continue_watching(10).unwrap();
        assert_eq!(cw.len(), 1);
        assert_eq!(cw[0].episode, 2);
        assert_eq!(db.list_watchlist().unwrap().len(), 1);
        assert_eq!(db.list_watch_history(10).unwrap().len(), 1);
        assert_eq!(db.get_setting("sync_last_at").unwrap().as_deref(), Some("1800000000"));
    }
}
