use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchProgress {
    pub tmdb_id: u64,
    pub media_type: String,
    pub season: u32,
    pub episode: u32,
    pub position_secs: f64,
    pub duration_secs: f64,
    pub updated_at: i64,
    pub completed: bool,
    pub title: Option<String>,
    pub poster_path: Option<String>,
    pub backdrop_path: Option<String>,
    pub episode_title: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertWatchProgressInput {
    pub tmdb_id: u64,
    pub media_type: String,
    pub season: u32,
    pub episode: u32,
    pub position_secs: f64,
    pub duration_secs: f64,
    pub title: Option<String>,
    pub poster_path: Option<String>,
    pub backdrop_path: Option<String>,
    pub episode_title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchlistItem {
    pub tmdb_id: u64,
    pub media_type: String,
    pub title: String,
    pub poster_path: Option<String>,
    pub backdrop_path: Option<String>,
    pub vote_average: Option<f64>,
    pub release_date: Option<String>,
    pub added_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddWatchlistInput {
    pub tmdb_id: u64,
    pub media_type: String,
    pub title: String,
    pub poster_path: Option<String>,
    pub backdrop_path: Option<String>,
    pub vote_average: Option<f64>,
    pub release_date: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchHistoryEntry {
    pub id: i64,
    pub tmdb_id: u64,
    pub media_type: String,
    pub season: u32,
    pub episode: u32,
    pub watched_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncProgressRow {
    pub tmdb_id: u64,
    pub media_type: String,
    pub season: u32,
    pub episode: u32,
    pub position_secs: f64,
    pub duration_secs: f64,
    pub updated_at: i64,
    pub completed: bool,
    pub deleted: bool,
    pub title: Option<String>,
    pub poster_path: Option<String>,
    pub backdrop_path: Option<String>,
    pub episode_title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncWatchlistRow {
    pub tmdb_id: u64,
    pub media_type: String,
    pub title: String,
    pub poster_path: Option<String>,
    pub backdrop_path: Option<String>,
    pub vote_average: Option<f64>,
    pub release_date: Option<String>,
    pub added_at: i64,
    pub updated_at: i64,
    pub deleted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncHistoryRow {
    pub tmdb_id: u64,
    pub media_type: String,
    pub season: u32,
    pub episode: u32,
    pub watched_at: i64,
}

#[derive(Clone)]
pub struct Database {
    conn: Arc<Mutex<Connection>>,
}

impl Database {
    pub fn open(db_path: &Path) -> AppResult<Self> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| AppError::Internal(format!("Failed to create db directory: {e}")))?;
        }
        let conn = Connection::open(db_path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;

        let db = Self {
            conn: Arc::new(Mutex::new(conn)),
        };
        db.run_migrations()?;
        Ok(db)
    }

    pub fn open_in_memory() -> AppResult<Self> {
        let conn = Connection::open_in_memory()?;
        let db = Self {
            conn: Arc::new(Mutex::new(conn)),
        };
        db.run_migrations()?;
        Ok(db)
    }

    fn with_conn<F, T>(&self, f: F) -> AppResult<T>
    where
        F: FnOnce(&Connection) -> AppResult<T>,
    {
        let guard = self
            .conn
            .lock()
            .map_err(|_| AppError::Internal("Database mutex poisoned".into()))?;
        f(&guard)
    }

    fn run_migrations(&self) -> AppResult<()> {
        self.with_conn(|conn| {
            conn.execute_batch(
                r#"
                CREATE TABLE IF NOT EXISTS schema_migrations (
                    version INTEGER PRIMARY KEY,
                    applied_at INTEGER NOT NULL
                );
                "#,
            )?;

            let current_version: i64 = conn
                .query_row(
                    "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                    [],
                    |row| row.get(0),
                )
                .unwrap_or(0);

            if current_version < 1 {
                conn.execute_batch(
                    r#"
                    BEGIN;

                    CREATE TABLE IF NOT EXISTS watch_progress (
                        tmdb_id INTEGER NOT NULL,
                        media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'tv')),
                        season INTEGER NOT NULL DEFAULT 0,
                        episode INTEGER NOT NULL DEFAULT 0,
                        position_secs REAL NOT NULL DEFAULT 0,
                        duration_secs REAL NOT NULL DEFAULT 0,
                        updated_at INTEGER NOT NULL,
                        completed INTEGER NOT NULL DEFAULT 0,
                        title TEXT,
                        poster_path TEXT,
                        backdrop_path TEXT,
                        episode_title TEXT,
                        PRIMARY KEY (tmdb_id, media_type, season, episode)
                    );

                    CREATE INDEX IF NOT EXISTS idx_watch_progress_updated
                        ON watch_progress (updated_at DESC);

                    CREATE TABLE IF NOT EXISTS watchlist (
                        tmdb_id INTEGER NOT NULL,
                        media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'tv')),
                        title TEXT NOT NULL,
                        poster_path TEXT,
                        backdrop_path TEXT,
                        vote_average REAL,
                        release_date TEXT,
                        added_at INTEGER NOT NULL,
                        PRIMARY KEY (tmdb_id, media_type)
                    );

                    CREATE INDEX IF NOT EXISTS idx_watchlist_added
                        ON watchlist (added_at DESC);

                    CREATE TABLE IF NOT EXISTS watch_history (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        tmdb_id INTEGER NOT NULL,
                        media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'tv')),
                        season INTEGER NOT NULL DEFAULT 0,
                        episode INTEGER NOT NULL DEFAULT 0,
                        watched_at INTEGER NOT NULL
                    );

                    CREATE INDEX IF NOT EXISTS idx_watch_history_watched
                        ON watch_history (watched_at DESC);

                    CREATE TABLE IF NOT EXISTS app_settings (
                        key TEXT PRIMARY KEY,
                        value TEXT NOT NULL
                    );

                    INSERT OR IGNORE INTO app_settings (key, value) VALUES
                        ('tmdb_api_key', ''),
                        ('primewire_domain', 'https://primewire.mov'),
                        ('vidfast_domain', 'https://vidfast.pro'),
                        ('vidlink_domain', 'https://vidlink.pro'),
                        ('vidsrc_domain', 'https://vidsrc.sh'),
                        ('vidcore_domain', 'https://vidcore.org'),
                        ('stream_addon_url', ''),
                        ('default_subtitle_lang', 'en'),
                        ('autoplay_next_episode', 'true'),
                        ('auto_skip_intro', 'true'),
                        ('auto_skip_credits', 'true'),
                        ('intro_skip_secs', '85'),
                        ('preferred_quality', '1080p'),
                        ('hardware_acceleration', 'true'),
                        ('proxy_buffer_size_mb', '64'),
                        ('update_manifest_url', '');

                    INSERT INTO schema_migrations (version, applied_at)
                    VALUES (1, strftime('%s', 'now'));

                    COMMIT;
                    "#,
                )?;
            }

            if current_version < 2 {
                conn.execute_batch(
                    r#"
                    BEGIN;
                    INSERT OR IGNORE INTO app_settings (key, value) VALUES ('update_manifest_url', '');
                    INSERT INTO schema_migrations (version, applied_at)
                    VALUES (2, strftime('%s', 'now'));
                    COMMIT;
                    "#,
                )?;
            }

            if current_version < 3 {
                conn.execute_batch(
                    r#"
                    BEGIN;
                    INSERT OR IGNORE INTO app_settings (key, value) VALUES
                        ('doh_enabled', 'true'),
                        ('isp_tunnel_mode', 'off');
                    INSERT INTO schema_migrations (version, applied_at)
                    VALUES (3, strftime('%s', 'now'));
                    COMMIT;
                    "#,
                )?;
            }

            if current_version < 4 {
                let has_wp_deleted: bool = conn
                    .query_row(
                        "SELECT COUNT(*) FROM pragma_table_info('watch_progress') WHERE name = 'deleted'",
                        [],
                        |r| r.get::<_, i64>(0),
                    )
                    .unwrap_or(0)
                    > 0;
                if !has_wp_deleted {
                    conn.execute(
                        "ALTER TABLE watch_progress ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0",
                        [],
                    )?;
                }

                let has_wl_deleted: bool = conn
                    .query_row(
                        "SELECT COUNT(*) FROM pragma_table_info('watchlist') WHERE name = 'deleted'",
                        [],
                        |r| r.get::<_, i64>(0),
                    )
                    .unwrap_or(0)
                    > 0;
                if !has_wl_deleted {
                    conn.execute(
                        "ALTER TABLE watchlist ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0",
                        [],
                    )?;
                }

                let has_wl_updated: bool = conn
                    .query_row(
                        "SELECT COUNT(*) FROM pragma_table_info('watchlist') WHERE name = 'updated_at'",
                        [],
                        |r| r.get::<_, i64>(0),
                    )
                    .unwrap_or(0)
                    > 0;
                if !has_wl_updated {
                    conn.execute(
                        "ALTER TABLE watchlist ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0",
                        [],
                    )?;
                    conn.execute("UPDATE watchlist SET updated_at = added_at WHERE updated_at = 0", [])?;
                }

                conn.execute_batch(
                    r#"
                    BEGIN;
                    INSERT OR IGNORE INTO app_settings (key, value) VALUES
                        ('sync_code', ''),
                        ('sync_supabase_url', ''),
                        ('sync_supabase_key', ''),
                        ('sync_last_at', '0');
                    INSERT INTO schema_migrations (version, applied_at)
                    VALUES (4, strftime('%s', 'now'));
                    COMMIT;
                    "#,
                )?;
            }

            Ok(())
        })
    }

    // ---- Settings ----

    pub fn get_all_settings(&self) -> AppResult<HashMap<String, String>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare("SELECT key, value FROM app_settings")?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            let mut map = HashMap::new();
            for row in rows {
                let (k, v) = row?;
                map.insert(k, v);
            }
            Ok(map)
        })
    }

    pub fn get_setting(&self, key: &str) -> AppResult<Option<String>> {
        self.with_conn(|conn| {
            let val = conn
                .query_row(
                    "SELECT value FROM app_settings WHERE key = ?1",
                    params![key],
                    |row| row.get(0),
                )
                .optional()?;
            Ok(val)
        })
    }

    pub fn set_setting(&self, key: &str, value: &str) -> AppResult<()> {
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )?;
            Ok(())
        })
    }

    pub fn set_settings_batch(&self, settings: &HashMap<String, String>) -> AppResult<()> {
        self.with_conn(|conn| {
            let tx = conn.unchecked_transaction()?;
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                )?;
                for (k, v) in settings {
                    stmt.execute(params![k, v])?;
                }
            }
            tx.commit()?;
            Ok(())
        })
    }

    // ---- Watch Progress ----

    pub fn upsert_watch_progress(&self, input: &UpsertWatchProgressInput) -> AppResult<WatchProgress> {
        validate_media_type(&input.media_type)?;
        let now = Utc::now().timestamp();
        let completed = input.duration_secs > 0.0
            && (input.position_secs / input.duration_secs) >= 0.90;

        self.with_conn(|conn| {
            conn.execute(
                r#"
                INSERT INTO watch_progress (
                    tmdb_id, media_type, season, episode,
                    position_secs, duration_secs, updated_at, completed, deleted,
                    title, poster_path, backdrop_path, episode_title
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9, ?10, ?11, ?12)
                ON CONFLICT(tmdb_id, media_type, season, episode) DO UPDATE SET
                    position_secs = excluded.position_secs,
                    duration_secs = CASE
                        WHEN excluded.duration_secs > 0 THEN excluded.duration_secs
                        ELSE watch_progress.duration_secs
                    END,
                    updated_at = excluded.updated_at,
                    completed = excluded.completed,
                    deleted = 0,
                    title = COALESCE(excluded.title, watch_progress.title),
                    poster_path = COALESCE(excluded.poster_path, watch_progress.poster_path),
                    backdrop_path = COALESCE(excluded.backdrop_path, watch_progress.backdrop_path),
                    episode_title = COALESCE(excluded.episode_title, watch_progress.episode_title)
                "#,
                params![
                    input.tmdb_id as i64,
                    input.media_type,
                    input.season,
                    input.episode,
                    input.position_secs,
                    input.duration_secs,
                    now,
                    if completed { 1 } else { 0 },
                    input.title,
                    input.poster_path,
                    input.backdrop_path,
                    input.episode_title,
                ],
            )?;

            Ok(WatchProgress {
                tmdb_id: input.tmdb_id,
                media_type: input.media_type.clone(),
                season: input.season,
                episode: input.episode,
                position_secs: input.position_secs,
                duration_secs: input.duration_secs,
                updated_at: now,
                completed,
                title: input.title.clone(),
                poster_path: input.poster_path.clone(),
                backdrop_path: input.backdrop_path.clone(),
                episode_title: input.episode_title.clone(),
            })
        })
    }

    pub fn get_watch_progress(
        &self,
        tmdb_id: u64,
        media_type: &str,
        season: u32,
        episode: u32,
    ) -> AppResult<Option<WatchProgress>> {
        validate_media_type(media_type)?;
        self.with_conn(|conn| {
            let row = conn
                .query_row(
                    r#"
                    SELECT tmdb_id, media_type, season, episode, position_secs, duration_secs,
                           updated_at, completed, title, poster_path, backdrop_path, episode_title
                    FROM watch_progress
                    WHERE tmdb_id = ?1 AND media_type = ?2 AND season = ?3 AND episode = ?4 AND deleted = 0
                    "#,
                    params![tmdb_id as i64, media_type, season, episode],
                    row_to_watch_progress,
                )
                .optional()?;
            Ok(row)
        })
    }

    pub fn get_show_progress(&self, tmdb_id: u64) -> AppResult<Vec<WatchProgress>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                r#"
                SELECT tmdb_id, media_type, season, episode, position_secs, duration_secs,
                       updated_at, completed, title, poster_path, backdrop_path, episode_title
                FROM watch_progress
                WHERE tmdb_id = ?1 AND media_type = 'tv' AND deleted = 0
                ORDER BY season ASC, episode ASC
                "#,
            )?;
            let rows = stmt.query_map(params![tmdb_id as i64], row_to_watch_progress)?;
            let mut result = Vec::new();
            for r in rows {
                result.push(r?);
            }
            Ok(result)
        })
    }

    pub fn list_continue_watching(&self, limit: u32) -> AppResult<Vec<WatchProgress>> {
        self.with_conn(|conn| {
            // Pick the latest incomplete progress per (tmdb_id, media_type)
            let mut stmt = conn.prepare(
                r#"
                SELECT wp.tmdb_id, wp.media_type, wp.season, wp.episode,
                       wp.position_secs, wp.duration_secs, wp.updated_at, wp.completed,
                       wp.title, wp.poster_path, wp.backdrop_path, wp.episode_title
                FROM watch_progress wp
                INNER JOIN (
                    SELECT tmdb_id, media_type, MAX(updated_at) AS max_updated
                    FROM watch_progress
                    WHERE completed = 0 AND deleted = 0 AND position_secs >= 3.0
                    GROUP BY tmdb_id, media_type
                ) latest
                ON wp.tmdb_id = latest.tmdb_id
                   AND wp.media_type = latest.media_type
                   AND wp.updated_at = latest.max_updated
                WHERE wp.completed = 0 AND wp.deleted = 0
                ORDER BY wp.updated_at DESC
                LIMIT ?1
                "#,
            )?;
            let rows = stmt.query_map(params![limit], row_to_watch_progress)?;
            let mut result = Vec::new();
            for r in rows {
                result.push(r?);
            }
            Ok(result)
        })
    }

    pub fn remove_continue_watching(&self, tmdb_id: u64, media_type: &str) -> AppResult<()> {
        validate_media_type(media_type)?;
        let now = Utc::now().timestamp();
        self.with_conn(|conn| {
            conn.execute(
                "UPDATE watch_progress SET deleted = 1, updated_at = ?3 WHERE tmdb_id = ?1 AND media_type = ?2",
                params![tmdb_id as i64, media_type, now],
            )?;
            Ok(())
        })
    }

    // ---- Watchlist ----

    pub fn add_to_watchlist(&self, input: &AddWatchlistInput) -> AppResult<WatchlistItem> {
        validate_media_type(&input.media_type)?;
        let now = Utc::now().timestamp();
        self.with_conn(|conn| {
            conn.execute(
                r#"
                INSERT INTO watchlist (
                    tmdb_id, media_type, title, poster_path, backdrop_path, vote_average, release_date, added_at, updated_at, deleted
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, 0)
                ON CONFLICT(tmdb_id, media_type) DO UPDATE SET
                    title = excluded.title,
                    poster_path = COALESCE(excluded.poster_path, watchlist.poster_path),
                    backdrop_path = COALESCE(excluded.backdrop_path, watchlist.backdrop_path),
                    vote_average = COALESCE(excluded.vote_average, watchlist.vote_average),
                    release_date = COALESCE(excluded.release_date, watchlist.release_date),
                    added_at = excluded.added_at,
                    updated_at = excluded.updated_at,
                    deleted = 0
                "#,
                params![
                    input.tmdb_id as i64,
                    input.media_type,
                    input.title,
                    input.poster_path,
                    input.backdrop_path,
                    input.vote_average,
                    input.release_date,
                    now
                ],
            )?;
            Ok(WatchlistItem {
                tmdb_id: input.tmdb_id,
                media_type: input.media_type.clone(),
                title: input.title.clone(),
                poster_path: input.poster_path.clone(),
                backdrop_path: input.backdrop_path.clone(),
                vote_average: input.vote_average,
                release_date: input.release_date.clone(),
                added_at: now,
            })
        })
    }

    pub fn remove_from_watchlist(&self, tmdb_id: u64, media_type: &str) -> AppResult<()> {
        validate_media_type(media_type)?;
        let now = Utc::now().timestamp();
        self.with_conn(|conn| {
            conn.execute(
                "UPDATE watchlist SET deleted = 1, updated_at = ?3 WHERE tmdb_id = ?1 AND media_type = ?2",
                params![tmdb_id as i64, media_type, now],
            )?;
            Ok(())
        })
    }

    pub fn list_watchlist(&self) -> AppResult<Vec<WatchlistItem>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                r#"
                SELECT tmdb_id, media_type, title, poster_path, backdrop_path, vote_average, release_date, added_at
                FROM watchlist
                WHERE deleted = 0
                ORDER BY added_at DESC
                "#,
            )?;
            let rows = stmt.query_map([], |row| {
                Ok(WatchlistItem {
                    tmdb_id: row.get::<_, i64>(0)? as u64,
                    media_type: row.get(1)?,
                    title: row.get(2)?,
                    poster_path: row.get(3)?,
                    backdrop_path: row.get(4)?,
                    vote_average: row.get(5)?,
                    release_date: row.get(6)?,
                    added_at: row.get(7)?,
                })
            })?;
            let mut items = Vec::new();
            for r in rows {
                items.push(r?);
            }
            Ok(items)
        })
    }

    pub fn is_in_watchlist(&self, tmdb_id: u64, media_type: &str) -> AppResult<bool> {
        validate_media_type(media_type)?;
        self.with_conn(|conn| {
            let exists: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM watchlist WHERE tmdb_id = ?1 AND media_type = ?2 AND deleted = 0",
                    params![tmdb_id as i64, media_type],
                    |row| row.get(0),
                )
                .optional()?;
            Ok(exists.is_some())
        })
    }

    // ---- Watch History ----

    pub fn record_watch_history(
        &self,
        tmdb_id: u64,
        media_type: &str,
        season: u32,
        episode: u32,
    ) -> AppResult<()> {
        validate_media_type(media_type)?;
        let now = Utc::now().timestamp();
        self.with_conn(|conn| {
            let recent: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM watch_history
                     WHERE tmdb_id = ?1 AND media_type = ?2 AND season = ?3 AND episode = ?4
                       AND watched_at >= ?5
                     LIMIT 1",
                    params![tmdb_id as i64, media_type, season, episode, now - 10],
                    |row| row.get(0),
                )
                .ok();
            if recent.is_some() {
                return Ok(());
            }
            conn.execute(
                "INSERT INTO watch_history (tmdb_id, media_type, season, episode, watched_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![tmdb_id as i64, media_type, season, episode, now],
            )?;
            Ok(())
        })
    }

    pub fn list_watch_history(&self, limit: u32) -> AppResult<Vec<WatchHistoryEntry>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT MAX(id) AS id, tmdb_id, media_type, season, episode, MAX(watched_at) AS watched_at
                 FROM watch_history
                 GROUP BY tmdb_id, media_type, season, episode
                 ORDER BY watched_at DESC
                 LIMIT ?1",
            )?;
            let rows = stmt.query_map(params![limit], |row| {
                Ok(WatchHistoryEntry {
                    id: row.get(0)?,
                    tmdb_id: row.get::<_, i64>(1)? as u64,
                    media_type: row.get(2)?,
                    season: row.get(3)?,
                    episode: row.get(4)?,
                    watched_at: row.get(5)?,
                })
            })?;
            let mut items = Vec::new();
            for r in rows {
                items.push(r?);
            }
            Ok(items)
        })
    }

    // ---- Cross-Device Sync Export / Merge ----

    pub fn export_progress_since(&self, since: i64, limit: u32) -> AppResult<Vec<SyncProgressRow>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                r#"
                SELECT tmdb_id, media_type, season, episode, position_secs, duration_secs,
                       updated_at, completed, deleted, title, poster_path, backdrop_path, episode_title
                FROM watch_progress
                WHERE updated_at >= ?1
                ORDER BY updated_at DESC
                LIMIT ?2
                "#,
            )?;
            let rows = stmt.query_map(params![since, limit], |row| {
                Ok(SyncProgressRow {
                    tmdb_id: row.get::<_, i64>(0)? as u64,
                    media_type: row.get(1)?,
                    season: row.get(2)?,
                    episode: row.get(3)?,
                    position_secs: row.get(4)?,
                    duration_secs: row.get(5)?,
                    updated_at: row.get(6)?,
                    completed: row.get::<_, i64>(7)? != 0,
                    deleted: row.get::<_, i64>(8)? != 0,
                    title: row.get(9)?,
                    poster_path: row.get(10)?,
                    backdrop_path: row.get(11)?,
                    episode_title: row.get(12)?,
                })
            })?;
            let mut items = Vec::new();
            for r in rows {
                items.push(r?);
            }
            Ok(items)
        })
    }

    pub fn export_watchlist_since(&self, since: i64, limit: u32) -> AppResult<Vec<SyncWatchlistRow>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                r#"
                SELECT tmdb_id, media_type, title, poster_path, backdrop_path, vote_average,
                       release_date, added_at, updated_at, deleted
                FROM watchlist
                WHERE updated_at >= ?1
                ORDER BY updated_at DESC
                LIMIT ?2
                "#,
            )?;
            let rows = stmt.query_map(params![since, limit], |row| {
                Ok(SyncWatchlistRow {
                    tmdb_id: row.get::<_, i64>(0)? as u64,
                    media_type: row.get(1)?,
                    title: row.get(2)?,
                    poster_path: row.get(3)?,
                    backdrop_path: row.get(4)?,
                    vote_average: row.get(5)?,
                    release_date: row.get(6)?,
                    added_at: row.get(7)?,
                    updated_at: row.get(8)?,
                    deleted: row.get::<_, i64>(9)? != 0,
                })
            })?;
            let mut items = Vec::new();
            for r in rows {
                items.push(r?);
            }
            Ok(items)
        })
    }

    pub fn export_history_since(&self, since: i64, limit: u32) -> AppResult<Vec<SyncHistoryRow>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                r#"
                SELECT DISTINCT tmdb_id, media_type, season, episode, watched_at
                FROM watch_history
                WHERE watched_at >= ?1
                ORDER BY watched_at DESC
                LIMIT ?2
                "#,
            )?;
            let rows = stmt.query_map(params![since, limit], |row| {
                Ok(SyncHistoryRow {
                    tmdb_id: row.get::<_, i64>(0)? as u64,
                    media_type: row.get(1)?,
                    season: row.get(2)?,
                    episode: row.get(3)?,
                    watched_at: row.get(4)?,
                })
            })?;
            let mut items = Vec::new();
            for r in rows {
                items.push(r?);
            }
            Ok(items)
        })
    }

    pub fn merge_sync_progress(&self, rows: &[SyncProgressRow]) -> AppResult<()> {
        if rows.is_empty() {
            return Ok(());
        }
        self.with_conn(|conn| {
            let tx = conn.unchecked_transaction()?;
            {
                let mut stmt = tx.prepare(
                    r#"
                    INSERT INTO watch_progress (
                        tmdb_id, media_type, season, episode,
                        position_secs, duration_secs, updated_at, completed, deleted,
                        title, poster_path, backdrop_path, episode_title
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
                    ON CONFLICT(tmdb_id, media_type, season, episode) DO UPDATE SET
                        position_secs = CASE WHEN excluded.updated_at >= watch_progress.updated_at THEN excluded.position_secs ELSE watch_progress.position_secs END,
                        duration_secs = CASE
                            WHEN excluded.updated_at >= watch_progress.updated_at THEN
                                CASE WHEN excluded.duration_secs > 0 THEN excluded.duration_secs ELSE watch_progress.duration_secs END
                            ELSE watch_progress.duration_secs
                        END,
                        completed = CASE WHEN excluded.updated_at >= watch_progress.updated_at THEN excluded.completed ELSE watch_progress.completed END,
                        deleted = CASE WHEN excluded.updated_at >= watch_progress.updated_at THEN excluded.deleted ELSE watch_progress.deleted END,
                        title = CASE WHEN excluded.updated_at >= watch_progress.updated_at THEN COALESCE(excluded.title, watch_progress.title) ELSE watch_progress.title END,
                        poster_path = CASE WHEN excluded.updated_at >= watch_progress.updated_at THEN COALESCE(excluded.poster_path, watch_progress.poster_path) ELSE watch_progress.poster_path END,
                        backdrop_path = CASE WHEN excluded.updated_at >= watch_progress.updated_at THEN COALESCE(excluded.backdrop_path, watch_progress.backdrop_path) ELSE watch_progress.backdrop_path END,
                        episode_title = CASE WHEN excluded.updated_at >= watch_progress.updated_at THEN COALESCE(excluded.episode_title, watch_progress.episode_title) ELSE watch_progress.episode_title END,
                        updated_at = MAX(excluded.updated_at, watch_progress.updated_at)
                    "#,
                )?;
                for r in rows {
                    if r.media_type != "movie" && r.media_type != "tv" {
                        continue;
                    }
                    stmt.execute(params![
                        r.tmdb_id as i64,
                        r.media_type,
                        r.season,
                        r.episode,
                        r.position_secs,
                        r.duration_secs,
                        r.updated_at,
                        if r.completed { 1 } else { 0 },
                        if r.deleted { 1 } else { 0 },
                        r.title,
                        r.poster_path,
                        r.backdrop_path,
                        r.episode_title,
                    ])?;
                }
            }
            tx.commit()?;
            Ok(())
        })
    }

    pub fn merge_sync_watchlist(&self, rows: &[SyncWatchlistRow]) -> AppResult<()> {
        if rows.is_empty() {
            return Ok(());
        }
        self.with_conn(|conn| {
            let tx = conn.unchecked_transaction()?;
            {
                let mut stmt = tx.prepare(
                    r#"
                    INSERT INTO watchlist (
                        tmdb_id, media_type, title, poster_path, backdrop_path,
                        vote_average, release_date, added_at, updated_at, deleted
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                    ON CONFLICT(tmdb_id, media_type) DO UPDATE SET
                        title = CASE WHEN excluded.updated_at >= watchlist.updated_at THEN excluded.title ELSE watchlist.title END,
                        poster_path = CASE WHEN excluded.updated_at >= watchlist.updated_at THEN COALESCE(excluded.poster_path, watchlist.poster_path) ELSE watchlist.poster_path END,
                        backdrop_path = CASE WHEN excluded.updated_at >= watchlist.updated_at THEN COALESCE(excluded.backdrop_path, watchlist.backdrop_path) ELSE watchlist.backdrop_path END,
                        vote_average = CASE WHEN excluded.updated_at >= watchlist.updated_at THEN COALESCE(excluded.vote_average, watchlist.vote_average) ELSE watchlist.vote_average END,
                        release_date = CASE WHEN excluded.updated_at >= watchlist.updated_at THEN COALESCE(excluded.release_date, watchlist.release_date) ELSE watchlist.release_date END,
                        added_at = CASE WHEN excluded.updated_at >= watchlist.updated_at THEN excluded.added_at ELSE watchlist.added_at END,
                        deleted = CASE WHEN excluded.updated_at >= watchlist.updated_at THEN excluded.deleted ELSE watchlist.deleted END,
                        updated_at = MAX(excluded.updated_at, watchlist.updated_at)
                    "#,
                )?;
                for r in rows {
                    if r.media_type != "movie" && r.media_type != "tv" {
                        continue;
                    }
                    stmt.execute(params![
                        r.tmdb_id as i64,
                        r.media_type,
                        r.title,
                        r.poster_path,
                        r.backdrop_path,
                        r.vote_average,
                        r.release_date,
                        r.added_at,
                        r.updated_at,
                        if r.deleted { 1 } else { 0 },
                    ])?;
                }
            }
            tx.commit()?;
            Ok(())
        })
    }

    pub fn merge_sync_history(&self, rows: &[SyncHistoryRow]) -> AppResult<()> {
        if rows.is_empty() {
            return Ok(());
        }
        self.with_conn(|conn| {
            let tx = conn.unchecked_transaction()?;
            {
                let mut check = tx.prepare(
                    "SELECT 1 FROM watch_history WHERE tmdb_id = ?1 AND media_type = ?2 AND season = ?3 AND episode = ?4 AND watched_at = ?5 LIMIT 1",
                )?;
                let mut insert = tx.prepare(
                    "INSERT INTO watch_history (tmdb_id, media_type, season, episode, watched_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                )?;
                for r in rows {
                    if r.media_type != "movie" && r.media_type != "tv" {
                        continue;
                    }
                    let exists: Option<i64> = check
                        .query_row(
                            params![r.tmdb_id as i64, r.media_type, r.season, r.episode, r.watched_at],
                            |row| row.get(0),
                        )
                        .optional()?;
                    if exists.is_none() {
                        insert.execute(params![
                            r.tmdb_id as i64,
                            r.media_type,
                            r.season,
                            r.episode,
                            r.watched_at,
                        ])?;
                    }
                }
            }
            tx.commit()?;
            Ok(())
        })
    }
}

fn validate_media_type(media_type: &str) -> AppResult<()> {
    match media_type {
        "movie" | "tv" => Ok(()),
        _ => Err(AppError::InvalidInput(format!(
            "media_type must be 'movie' or 'tv', got '{media_type}'"
        ))),
    }
}

fn row_to_watch_progress(row: &rusqlite::Row<'_>) -> rusqlite::Result<WatchProgress> {
    Ok(WatchProgress {
        tmdb_id: row.get::<_, i64>(0)? as u64,
        media_type: row.get(1)?,
        season: row.get(2)?,
        episode: row.get(3)?,
        position_secs: row.get(4)?,
        duration_secs: row.get(5)?,
        updated_at: row.get(6)?,
        completed: row.get::<_, i64>(7)? != 0,
        title: row.get(8)?,
        poster_path: row.get(9)?,
        backdrop_path: row.get(10)?,
        episode_title: row.get(11)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrations_and_settings_defaults() {
        let db = Database::open_in_memory().unwrap();
        let settings = db.get_all_settings().unwrap();
        assert_eq!(settings.get("preferred_quality").map(String::as_str), Some("1080p"));
        assert_eq!(settings.get("proxy_buffer_size_mb").map(String::as_str), Some("64"));

        db.set_setting("tmdb_api_key", "test_key_123").unwrap();
        assert_eq!(
            db.get_setting("tmdb_api_key").unwrap().as_deref(),
            Some("test_key_123")
        );
    }

    #[test]
    fn watch_progress_auto_completes_at_90_percent() {
        let db = Database::open_in_memory().unwrap();
        let incomplete = db
            .upsert_watch_progress(&UpsertWatchProgressInput {
                tmdb_id: 550,
                media_type: "movie".into(),
                season: 0,
                episode: 0,
                position_secs: 500.0,
                duration_secs: 1000.0,
                title: Some("Fight Club".into()),
                poster_path: None,
                backdrop_path: None,
                episode_title: None,
            })
            .unwrap();
        assert!(!incomplete.completed);
        assert_eq!(db.list_continue_watching(10).unwrap().len(), 1);

        let complete = db
            .upsert_watch_progress(&UpsertWatchProgressInput {
                tmdb_id: 550,
                media_type: "movie".into(),
                season: 0,
                episode: 0,
                position_secs: 905.0,
                duration_secs: 1000.0,
                title: Some("Fight Club".into()),
                poster_path: None,
                backdrop_path: None,
                episode_title: None,
            })
            .unwrap();
        assert!(complete.completed);
        assert_eq!(db.list_continue_watching(10).unwrap().len(), 0);
    }

    #[test]
    fn watchlist_crud() {
        let db = Database::open_in_memory().unwrap();
        db.add_to_watchlist(&AddWatchlistInput {
            tmdb_id: 1396,
            media_type: "tv".into(),
            title: "Breaking Bad".into(),
            poster_path: Some("/poster.jpg".into()),
            backdrop_path: None,
            vote_average: Some(8.9),
            release_date: Some("2008-01-20".into()),
        })
        .unwrap();
        assert!(db.is_in_watchlist(1396, "tv").unwrap());
        assert_eq!(db.list_watchlist().unwrap().len(), 1);
        db.remove_from_watchlist(1396, "tv").unwrap();
        assert!(!db.is_in_watchlist(1396, "tv").unwrap());
    }
}
