use std::time::Duration;

use moka::future::Cache;
use serde_json::Value;

#[derive(Clone)]
pub struct AppCaches {
    /// In-memory LRU + TTL cache for TMDB JSON responses (15 min TTL, 500 entries)
    pub tmdb: Cache<String, Value>,
    /// In-memory LRU + TTL cache for resolved stream sources (20 min TTL, 200 entries)
    pub streams: Cache<String, Value>,
}

impl AppCaches {
    pub fn new() -> Self {
        let tmdb = Cache::builder()
            .max_capacity(500)
            .time_to_live(Duration::from_secs(15 * 60))
            .build();

        let streams = Cache::builder()
            .max_capacity(200)
            .time_to_live(Duration::from_secs(20 * 60))
            .build();

        Self { tmdb, streams }
    }

    pub fn clear_all(&self) {
        self.tmdb.invalidate_all();
        self.streams.invalidate_all();
    }

    pub async fn clear_tmdb_async(&self) {
        self.tmdb.invalidate_all();
        self.tmdb.run_pending_tasks().await;
    }

    pub async fn clear_all_async(&self) {
        self.tmdb.invalidate_all();
        self.streams.invalidate_all();
        self.tmdb.run_pending_tasks().await;
        self.streams.run_pending_tasks().await;
    }
}

impl Default for AppCaches {
    fn default() -> Self {
        Self::new()
    }
}
