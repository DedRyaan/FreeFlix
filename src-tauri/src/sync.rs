use aes_gcm::{
    aead::{Aead, AeadCore, KeyInit, OsRng},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use hmac::{Hmac, Mac};
use pbkdf2::pbkdf2_hmac;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::Duration;

use crate::db::{Database, SyncHistoryRow, SyncProgressRow, SyncWatchlistRow};
use crate::error::{AppError, AppResult};

pub const DEFAULT_SUPABASE_URL: &str = "https://quxxbbkbgbnehxtlrkfz.supabase.co";
pub const DEFAULT_SUPABASE_PUBLISHABLE_KEY: &str = "sb_publishable_LX5ev-X9K1V0eFzUtsjthA_Bv6QEuaz";
pub const DEFAULT_KDF_ITERS: u32 = 100_000;
const ENVELOPE_VERSION: u8 = 0x02;

type HmacSha256 = Hmac<Sha256>;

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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatus {
    pub exists: bool,
    pub locked_until: i64,
    pub kdf_iters: u32,
}

#[derive(Debug, Serialize)]
struct LegacyRpcPayload<'a> {
    p_sync_code: &'a str,
    p_progress: &'a [SyncProgressRow],
    p_watchlist: &'a [SyncWatchlistRow],
    p_history: &'a [SyncHistoryRow],
    p_since: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyRpcResponse {
    server_time: i64,
    #[serde(default)]
    progress: Vec<SyncProgressRow>,
    #[serde(default)]
    watchlist: Vec<SyncWatchlistRow>,
    #[serde(default)]
    history: Vec<SyncHistoryRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "t", content = "d")]
enum EncryptedSyncPayload {
    P(SyncProgressRow),
    W(SyncWatchlistRow),
    H(SyncHistoryRow),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EncryptedItemDto {
    item_id: String,
    ciphertext: String,
    #[serde(default)]
    item_seq: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaultStatusRpcResponse {
    #[serde(default)]
    exists: bool,
    #[serde(default)]
    locked_until: i64,
    #[serde(default = "default_kdf_iters")]
    kdf_iters: u32,
}

fn default_kdf_iters() -> u32 {
    DEFAULT_KDF_ITERS
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaultCreateRpcResponse {
    #[serde(default)]
    ok: bool,
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaultSyncRpcResponse {
    #[serde(default)]
    ok: bool,
    error: Option<String>,
    attempts_left: Option<u32>,
    retry_after_secs: Option<i64>,
    #[serde(default)]
    server_time: i64,
    #[serde(default)]
    last_seq: i64,
    #[serde(default)]
    has_more: bool,
    #[serde(default)]
    items: Vec<EncryptedItemDto>,
}

fn validate_sync_code(raw: &str) -> AppResult<String> {
    let clean = raw.trim().to_string();
    let len = clean.chars().count();
    if !(12..=128).contains(&len) {
        return Err(AppError::InvalidInput(
            "Sync code must be between 12 and 128 characters.".into(),
        ));
    }
    Ok(clean)
}

fn validate_pin(raw: &str) -> AppResult<String> {
    let clean = raw.trim().to_string();
    if !(4..=12).contains(&clean.len()) || !clean.bytes().all(|b| b.is_ascii_digit()) {
        return Err(AppError::InvalidInput(
            "Owner PIN must be 4 to 12 digits.".into(),
        ));
    }
    Ok(clean)
}

fn format_lockout(retry_secs: i64) -> String {
    let secs = retry_secs.max(1);
    if secs >= 60 {
        let mins = (secs + 59) / 60;
        format!("Too many wrong PIN attempts. Locked for {mins} min.")
    } else {
        format!("Too many wrong PIN attempts. Locked for {secs}s.")
    }
}

fn format_vault_error(
    code: Option<&str>,
    attempts_left: Option<u32>,
    retry_after_secs: Option<i64>,
) -> AppError {
    match code {
        Some("INVALID_PIN") => {
            if let Some(left) = attempts_left {
                AppError::InvalidInput(format!(
                    "Incorrect PIN — {left} {} remaining before temporary lockout.",
                    if left == 1 { "attempt" } else { "attempts" }
                ))
            } else {
                AppError::InvalidInput("Incorrect PIN.".into())
            }
        }
        Some("VAULT_LOCKED") => {
            AppError::InvalidInput(format_lockout(retry_after_secs.unwrap_or(900)))
        }
        Some("VAULT_EXISTS") => {
            AppError::InvalidInput("That sync code is already registered. Generate a new code or join it with its PIN.".into())
        }
        Some("VAULT_NOT_FOUND") => {
            AppError::InvalidInput("Encrypted sync group not found.".into())
        }
        Some(other) => AppError::Internal(format!("Cloud sync error: {other}")),
        None => AppError::Internal("Cloud sync request rejected.".into()),
    }
}

/// Derives two independent 256-bit keys from `(sync_code, pin)` using PBKDF2-HMAC-SHA256
/// followed by HMAC-SHA256 domain separation:
/// - `auth_key` (hex): sent to Supabase to prove PIN ownership (stored server-side only as SHA-256)
/// - `enc_key` (raw 32B): NEVER leaves this device; used for local AES-256-GCM encryption
pub fn derive_vault_keys(sync_code: &str, pin: &str, kdf_iters: u32) -> (String, [u8; 32]) {
    let iters = kdf_iters.clamp(50_000, 600_000);
    let mut salt_hasher = Sha256::new();
    salt_hasher.update(b"freeflix-e2ee-v2-salt:");
    salt_hasher.update(sync_code.trim().as_bytes());
    let salt = salt_hasher.finalize();

    let mut master = [0u8; 32];
    pbkdf2_hmac::<Sha256>(pin.trim().as_bytes(), &salt, iters, &mut master);

    let mut auth_mac =
        <HmacSha256 as Mac>::new_from_slice(&master).expect("HMAC accepts 32-byte key");
    auth_mac.update(b"freeflix-auth-v2");
    let auth_bytes = auth_mac.finalize().into_bytes();

    let mut enc_mac =
        <HmacSha256 as Mac>::new_from_slice(&master).expect("HMAC accepts 32-byte key");
    enc_mac.update(b"freeflix-enc-v2");
    let enc_bytes = enc_mac.finalize().into_bytes();

    let mut enc_key = [0u8; 32];
    enc_key.copy_from_slice(&enc_bytes);

    (hex::encode(auth_bytes), enc_key)
}

fn compute_item_id(enc_key: &[u8; 32], logical_key: &str) -> String {
    let mut mac = <HmacSha256 as Mac>::new_from_slice(enc_key).expect("HMAC accepts 32-byte key");
    mac.update(b"freeflix-item-id-v2:");
    mac.update(logical_key.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

fn encrypt_item(enc_key: &[u8; 32], payload: &EncryptedSyncPayload) -> AppResult<String> {
    let plaintext = serde_json::to_vec(payload)
        .map_err(|e| AppError::Internal(format!("Serialize sync item failed: {e}")))?;
    let cipher = Aes256Gcm::new_from_slice(enc_key)
        .map_err(|e| AppError::Internal(format!("Cipher init failed: {e}")))?;
    let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
    let ct = cipher
        .encrypt(&nonce, plaintext.as_slice())
        .map_err(|_| AppError::Internal("Failed to encrypt sync item.".into()))?;

    let mut out = Vec::with_capacity(1 + nonce.len() + ct.len());
    out.push(ENVELOPE_VERSION);
    out.extend_from_slice(nonce.as_slice());
    out.extend_from_slice(&ct);
    Ok(B64.encode(out))
}

fn decrypt_item(enc_key: &[u8; 32], encoded: &str) -> AppResult<EncryptedSyncPayload> {
    let raw = B64
        .decode(encoded.trim())
        .map_err(|_| AppError::Internal("Corrupted encrypted sync payload.".into()))?;
    if raw.len() < 1 + 12 + 16 || raw[0] != ENVELOPE_VERSION {
        return Err(AppError::Internal("Unsupported encrypted sync payload.".into()));
    }
    let nonce = Nonce::from_slice(&raw[1..13]);
    let ct = &raw[13..];
    let cipher = Aes256Gcm::new_from_slice(enc_key)
        .map_err(|e| AppError::Internal(format!("Cipher init failed: {e}")))?;
    let pt = cipher
        .decrypt(nonce, ct)
        .map_err(|_| AppError::Internal("Failed to decrypt sync item (wrong PIN or tampered data).".into()))?;
    serde_json::from_slice(&pt)
        .map_err(|_| AppError::Internal("Invalid decrypted sync payload.".into()))
}

fn parse_enc_key_hex(raw: &str) -> AppResult<[u8; 32]> {
    let bytes = hex::decode(raw.trim())
        .map_err(|_| AppError::Internal("Stored encryption key is invalid.".into()))?;
    if bytes.len() != 32 {
        return Err(AppError::Internal("Stored encryption key has wrong length.".into()));
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&bytes);
    Ok(out)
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

    fn resolve_endpoints(
        &self,
        custom_url: Option<&str>,
        custom_key: Option<&str>,
    ) -> AppResult<(String, String)> {
        let url = custom_url
            .map(|s| s.trim().trim_end_matches('/').to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                self.db
                    .get_setting("sync_supabase_url")
                    .ok()
                    .flatten()
                    .map(|s| s.trim().trim_end_matches('/').to_string())
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_else(|| DEFAULT_SUPABASE_URL.to_string());

        let api_key = custom_key
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                self.db
                    .get_setting("sync_supabase_key")
                    .ok()
                    .flatten()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_else(|| DEFAULT_SUPABASE_PUBLISHABLE_KEY.to_string());

        Ok((url, api_key))
    }

    fn resolve_active_config(&self) -> AppResult<Option<(String, String, String, String, i64)>> {
        let sync_code = self
            .db
            .get_setting("sync_code")?
            .unwrap_or_default()
            .trim()
            .to_string();
        if sync_code.is_empty() {
            return Ok(None);
        }
        let sync_code = validate_sync_code(&sync_code)?;
        let mode = self
            .db
            .get_setting("sync_mode")?
            .unwrap_or_else(|| "v1".into());
        let (url, api_key) = self.resolve_endpoints(None, None)?;
        let last_at = self
            .db
            .get_setting("sync_last_at")?
            .and_then(|s| s.trim().parse::<i64>().ok())
            .unwrap_or(0);
        Ok(Some((sync_code, mode, url, api_key, last_at)))
    }

    pub async fn check_vault_status(
        &self,
        sync_code: &str,
        custom_url: Option<&str>,
        custom_key: Option<&str>,
    ) -> AppResult<VaultStatus> {
        let code = validate_sync_code(sync_code)?;
        let (base_url, api_key) = self.resolve_endpoints(custom_url, custom_key)?;
        let endpoint = format!("{base_url}/rest/v1/rpc/freeflix_vault_status");
        let resp = self
            .http
            .post(&endpoint)
            .header("apikey", &api_key)
            .bearer_auth(&api_key)
            .json(&serde_json::json!({ "p_sync_code": code }))
            .timeout(Duration::from_secs(12))
            .send()
            .await
            .map_err(|e| AppError::Internal(format!("Could not reach sync server: {e}")))?;

        let status = resp.status();
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(AppError::Internal(format!(
                "Vault check failed (HTTP {}): {}",
                status.as_u16(),
                body.chars().take(200).collect::<String>()
            )));
        }

        let parsed: VaultStatusRpcResponse = resp
            .json()
            .await
            .map_err(|e| AppError::Internal(format!("Invalid vault status response: {e}")))?;

        Ok(VaultStatus {
            exists: parsed.exists,
            locked_until: parsed.locked_until,
            kdf_iters: parsed.kdf_iters,
        })
    }

    pub async fn create_encrypted_vault(
        &self,
        sync_code: &str,
        pin: &str,
        custom_url: Option<&str>,
        custom_key: Option<&str>,
    ) -> AppResult<SyncResult> {
        let code = validate_sync_code(sync_code)?;
        let pin = validate_pin(pin)?;
        let (base_url, api_key) = self.resolve_endpoints(custom_url, custom_key)?;

        let code_for_kdf = code.clone();
        let pin_for_kdf = pin.clone();
        let (auth_key, enc_key) = tokio::task::spawn_blocking(move || {
            derive_vault_keys(&code_for_kdf, &pin_for_kdf, DEFAULT_KDF_ITERS)
        })
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;

        let endpoint = format!("{base_url}/rest/v1/rpc/freeflix_vault_create");
        let resp = self
            .http
            .post(&endpoint)
            .header("apikey", &api_key)
            .bearer_auth(&api_key)
            .json(&serde_json::json!({
                "p_sync_code": code,
                "p_auth_key": auth_key,
                "p_kdf_iters": DEFAULT_KDF_ITERS
            }))
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| AppError::Internal(format!("Could not create encrypted vault: {e}")))?;

        let status = resp.status();
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(AppError::Internal(format!(
                "Vault creation failed (HTTP {}): {}",
                status.as_u16(),
                body.chars().take(200).collect::<String>()
            )));
        }

        let created: VaultCreateRpcResponse = resp
            .json()
            .await
            .map_err(|e| AppError::Internal(format!("Invalid vault create response: {e}")))?;
        if !created.ok {
            return Err(format_vault_error(created.error.as_deref(), None, None));
        }

        // Persist derived keys locally (plaintext PIN is dropped immediately and never saved!)
        let db = self.db.clone();
        let code_save = code.clone();
        let auth_save = auth_key.clone();
        let enc_save = hex::encode(enc_key);
        let url_save = custom_url.map(|s| s.trim().to_string());
        let key_save = custom_key.map(|s| s.trim().to_string());
        tokio::task::spawn_blocking(move || {
            let mut batch = std::collections::HashMap::new();
            batch.insert("sync_code".into(), code_save);
            batch.insert("sync_mode".into(), "v2".into());
            batch.insert("sync_auth_key".into(), auth_save);
            batch.insert("sync_enc_key".into(), enc_save);
            batch.insert("sync_last_at".into(), "0".into());
            batch.insert("sync_last_seq".into(), "0".into());
            if let Some(u) = url_save {
                batch.insert("sync_supabase_url".into(), u);
            }
            if let Some(k) = key_save {
                batch.insert("sync_supabase_key".into(), k);
            }
            db.set_settings_batch(&batch)
        })
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

        self.sync_vault_v2(&code, &auth_key, &enc_key, &base_url, &api_key, 0, 0)
            .await
    }

    pub async fn join_encrypted_vault(
        &self,
        sync_code: &str,
        pin: &str,
        custom_url: Option<&str>,
        custom_key: Option<&str>,
    ) -> AppResult<SyncResult> {
        let code = validate_sync_code(sync_code)?;
        let pin = validate_pin(pin)?;
        let (base_url, api_key) = self.resolve_endpoints(custom_url, custom_key)?;

        let status = self
            .check_vault_status(&code, custom_url, custom_key)
            .await?;
        if !status.exists {
            return Err(AppError::InvalidInput(
                "No encrypted sync vault exists for that code.".into(),
            ));
        }

        let code_for_kdf = code.clone();
        let pin_for_kdf = pin.clone();
        let iters = status.kdf_iters;
        let (auth_key, enc_key) = tokio::task::spawn_blocking(move || {
            derive_vault_keys(&code_for_kdf, &pin_for_kdf, iters)
        })
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;

        // Verify PIN & pull/decrypt first WITHOUT overwriting current saved sync credentials until verified!
        let sync_res = self
            .sync_vault_v2(&code, &auth_key, &enc_key, &base_url, &api_key, 0, 0)
            .await?;

        let db = self.db.clone();
        let code_save = code.clone();
        let auth_save = auth_key.clone();
        let enc_save = hex::encode(enc_key);
        let url_save = custom_url.map(|s| s.trim().to_string());
        let key_save = custom_key.map(|s| s.trim().to_string());
        tokio::task::spawn_blocking(move || {
            let mut batch = std::collections::HashMap::new();
            batch.insert("sync_code".into(), code_save);
            batch.insert("sync_mode".into(), "v2".into());
            batch.insert("sync_auth_key".into(), auth_save);
            batch.insert("sync_enc_key".into(), enc_save);
            if let Some(u) = url_save {
                batch.insert("sync_supabase_url".into(), u);
            }
            if let Some(k) = key_save {
                batch.insert("sync_supabase_key".into(), k);
            }
            db.set_settings_batch(&batch)
        })
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

        Ok(sync_res)
    }

    async fn call_vault_sync_rpc(
        &self,
        base_url: &str,
        api_key: &str,
        sync_code: &str,
        auth_key: &str,
        items: &[EncryptedItemDto],
        since_seq: i64,
    ) -> AppResult<VaultSyncRpcResponse> {
        let endpoint = format!("{base_url}/rest/v1/rpc/freeflix_vault_sync");
        let resp = self
            .http
            .post(&endpoint)
            .header("apikey", api_key)
            .bearer_auth(api_key)
            .json(&serde_json::json!({
                "p_sync_code": sync_code,
                "p_auth_key": auth_key,
                "p_items": items,
                "p_since_seq": since_seq
            }))
            .timeout(Duration::from_secs(20))
            .send()
            .await
            .map_err(|e| AppError::Internal(format!("Encrypted sync request failed: {e}")))?;

        let status = resp.status();
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(AppError::Internal(format!(
                "Encrypted sync returned HTTP {}: {}",
                status.as_u16(),
                body.chars().take(240).collect::<String>()
            )));
        }

        let rpc_res: VaultSyncRpcResponse = resp
            .json()
            .await
            .map_err(|e| AppError::Internal(format!("Invalid encrypted sync response: {e}")))?;

        if !rpc_res.ok {
            return Err(format_vault_error(
                rpc_res.error.as_deref(),
                rpc_res.attempts_left,
                rpc_res.retry_after_secs,
            ));
        }

        Ok(rpc_res)
    }

    #[allow(clippy::too_many_arguments)]
    async fn sync_vault_v2(
        &self,
        sync_code: &str,
        auth_key: &str,
        enc_key: &[u8; 32],
        base_url: &str,
        api_key: &str,
        since_at: i64,
        mut since_seq: i64,
    ) -> AppResult<SyncResult> {
        // Step 1: Pull and decrypt remote updates FIRST so offline devices merge newer
        // remote state before re-encrypting & pushing local rows (prevents overwriting newer writes).
        let mut pulled_progress = 0usize;
        let mut pulled_watchlist = 0usize;
        let mut pulled_history = 0usize;
        let mut server_time: i64;
        let mut highest_seq = since_seq;

        loop {
            let pull_res = self
                .call_vault_sync_rpc(base_url, api_key, sync_code, auth_key, &[], since_seq)
                .await?;
            server_time = pull_res.server_time;
            highest_seq = highest_seq.max(pull_res.last_seq);

            if pull_res.items.is_empty() {
                break;
            }

            let mut max_batch_seq = since_seq;
            let mut progress_rows = Vec::new();
            let mut watchlist_rows = Vec::new();
            let mut history_rows = Vec::new();

            for dto in &pull_res.items {
                if dto.item_seq > max_batch_seq {
                    max_batch_seq = dto.item_seq;
                }
                match decrypt_item(enc_key, &dto.ciphertext)? {
                    EncryptedSyncPayload::P(r) => progress_rows.push(r),
                    EncryptedSyncPayload::W(r) => watchlist_rows.push(r),
                    EncryptedSyncPayload::H(r) => history_rows.push(r),
                }
            }

            pulled_progress += progress_rows.len();
            pulled_watchlist += watchlist_rows.len();
            pulled_history += history_rows.len();

            let db = self.db.clone();
            tokio::task::spawn_blocking(move || {
                if !progress_rows.is_empty() {
                    db.merge_sync_progress(&progress_rows)?;
                }
                if !watchlist_rows.is_empty() {
                    db.merge_sync_watchlist(&watchlist_rows)?;
                }
                if !history_rows.is_empty() {
                    db.merge_sync_history(&history_rows)?;
                }
                Ok::<_, AppError>(())
            })
            .await
            .map_err(|e| AppError::Internal(e.to_string()))??;

            if !pull_res.has_more || max_batch_seq <= since_seq {
                break;
            }
            since_seq = max_batch_seq;
        }

        // Step 2: Export local rows changed since `since_at`, encrypt individually with AES-256-GCM, and push.
        let db = self.db.clone();
        let (local_progress, local_watchlist, local_history) = tokio::task::spawn_blocking(move || {
            let p = db.export_progress_since(since_at, 200)?;
            let w = db.export_watchlist_since(since_at, 150)?;
            let h = db.export_history_since(since_at, 120)?;
            Ok::<_, AppError>((p, w, h))
        })
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

        let pushed_progress = local_progress.len();
        let pushed_watchlist = local_watchlist.len();
        let pushed_history = local_history.len();

        let mut encrypted_items =
            Vec::with_capacity(pushed_progress + pushed_watchlist + pushed_history);

        for row in local_progress {
            let item_id = compute_item_id(
                enc_key,
                &format!("p:{}:{}:{}:{}", row.tmdb_id, row.media_type, row.season, row.episode),
            );
            let ciphertext = encrypt_item(enc_key, &EncryptedSyncPayload::P(row))?;
            encrypted_items.push(EncryptedItemDto {
                item_id,
                ciphertext,
                item_seq: 0,
            });
        }
        for row in local_watchlist {
            let item_id =
                compute_item_id(enc_key, &format!("w:{}:{}", row.tmdb_id, row.media_type));
            let ciphertext = encrypt_item(enc_key, &EncryptedSyncPayload::W(row))?;
            encrypted_items.push(EncryptedItemDto {
                item_id,
                ciphertext,
                item_seq: 0,
            });
        }
        for row in local_history {
            let item_id = compute_item_id(
                enc_key,
                &format!(
                    "h:{}:{}:{}:{}:{}",
                    row.tmdb_id, row.media_type, row.season, row.episode, row.watched_at
                ),
            );
            let ciphertext = encrypt_item(enc_key, &EncryptedSyncPayload::H(row))?;
            encrypted_items.push(EncryptedItemDto {
                item_id,
                ciphertext,
                item_seq: 0,
            });
        }

        for chunk in encrypted_items.chunks(400) {
            let push_res = self
                .call_vault_sync_rpc(base_url, api_key, sync_code, auth_key, chunk, highest_seq)
                .await?;
            server_time = push_res.server_time;
            highest_seq = highest_seq.max(push_res.last_seq);
        }

        let db = self.db.clone();
        let last_at_str = server_time.to_string();
        let last_seq_str = highest_seq.to_string();
        tokio::task::spawn_blocking(move || {
            db.set_setting("sync_last_at", &last_at_str)?;
            db.set_setting("sync_last_seq", &last_seq_str)?;
            Ok::<_, AppError>(())
        })
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

        Ok(SyncResult {
            synced_at: server_time,
            pushed_progress,
            pulled_progress,
            pushed_watchlist,
            pulled_watchlist,
            pushed_history,
            pulled_history,
        })
    }

    pub async fn sync_now(&self, force_full: bool) -> AppResult<Option<SyncResult>> {
        let Some((sync_code, mode, base_url, api_key, last_at)) = self.resolve_active_config()?
        else {
            return Ok(None);
        };

        if mode == "v2" {
            let auth_key = self
                .db
                .get_setting("sync_auth_key")?
                .unwrap_or_default()
                .trim()
                .to_string();
            let enc_hex = self
                .db
                .get_setting("sync_enc_key")?
                .unwrap_or_default()
                .trim()
                .to_string();
            if auth_key.is_empty() || enc_hex.is_empty() {
                return Err(AppError::InvalidInput(
                    "Encrypted sync keys missing on this device. Please unlink and re-link with your PIN.".into(),
                ));
            }
            let enc_key = parse_enc_key_hex(&enc_hex)?;
            let since_at = if force_full { 0 } else { (last_at - 10).max(0) };
            let since_seq = if force_full {
                0
            } else {
                self.db
                    .get_setting("sync_last_seq")?
                    .and_then(|s| s.trim().parse::<i64>().ok())
                    .unwrap_or(0)
            };
            let res = self
                .sync_vault_v2(&sync_code, &auth_key, &enc_key, &base_url, &api_key, since_at, since_seq)
                .await?;
            return Ok(Some(res));
        }

        // Legacy v1 sync path (keeps existing un-upgraded sync groups working)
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
        let payload = LegacyRpcPayload {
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

        let rpc_res: LegacyRpcResponse = resp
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
    use std::sync::{Arc, Mutex};

    #[test]
    fn key_derivation_and_aes_gcm_roundtrip() {
        let (auth1, enc1) = derive_vault_keys("maple-cloud-orbit-742", "482910", DEFAULT_KDF_ITERS);
        let (auth2, enc2) = derive_vault_keys("maple-cloud-orbit-742", "482910", DEFAULT_KDF_ITERS);
        let (auth_wrong, enc_wrong) =
            derive_vault_keys("maple-cloud-orbit-742", "482911", DEFAULT_KDF_ITERS);

        assert_eq!(auth1, auth2);
        assert_eq!(enc1, enc2);
        assert_ne!(auth1, hex::encode(enc1));
        assert_ne!(auth1, auth_wrong);
        assert_ne!(enc1, enc_wrong);

        let payload = EncryptedSyncPayload::W(SyncWatchlistRow {
            tmdb_id: 550,
            media_type: "movie".into(),
            title: "Fight Club".into(),
            poster_path: Some("/fc.jpg".into()),
            backdrop_path: None,
            vote_average: Some(8.4),
            release_date: Some("1999-10-15".into()),
            added_at: 1799999900,
            updated_at: 1799999950,
            deleted: false,
        });

        let ct1 = encrypt_item(&enc1, &payload).unwrap();
        let ct2 = encrypt_item(&enc1, &payload).unwrap();
        assert_ne!(ct1, ct2, "Each encryption must use a fresh random nonce");
        assert!(!ct1.contains("Fight Club"), "Ciphertext must not leak plaintext");

        let decrypted = decrypt_item(&enc1, &ct1).unwrap();
        match decrypted {
            EncryptedSyncPayload::W(r) => assert_eq!(r.title, "Fight Club"),
            _ => panic!("Unexpected payload variant"),
        }

        // Wrong key must fail authentication
        assert!(decrypt_item(&enc_wrong, &ct1).is_err());

        // Tampered ciphertext must fail GCM tag verification
        let mut raw = B64.decode(&ct1).unwrap();
        let last = raw.len() - 1;
        raw[last] ^= 0x01;
        assert!(decrypt_item(&enc1, &B64.encode(raw)).is_err());
    }

    #[tokio::test]
    async fn encrypted_vault_create_join_zero_plaintext_test() {
        #[derive(Default)]
        struct MockVault {
            auth_key: Option<String>,
            items: Vec<(String, String, i64)>,
            seq: i64,
        }

        let state = Arc::new(Mutex::new(MockVault::default()));
        let st_status = state.clone();
        let st_create = state.clone();
        let st_sync = state.clone();

        let mock = Router::new()
            .route(
                "/rest/v1/rpc/freeflix_vault_status",
                post(move |Json(_body): Json<serde_json::Value>| {
                    let s = st_status.clone();
                    async move {
                        let exists = s.lock().unwrap().auth_key.is_some();
                        Json(json!({ "exists": exists, "lockedUntil": 0, "kdfIters": DEFAULT_KDF_ITERS }))
                    }
                }),
            )
            .route(
                "/rest/v1/rpc/freeflix_vault_create",
                post(move |Json(body): Json<serde_json::Value>| {
                    let s = st_create.clone();
                    async move {
                        let mut g = s.lock().unwrap();
                        g.auth_key = Some(body["p_auth_key"].as_str().unwrap().to_string());
                        Json(json!({ "ok": true, "serverTime": 1800000000, "lastSeq": 0 }))
                    }
                }),
            )
            .route(
                "/rest/v1/rpc/freeflix_vault_sync",
                post(move |Json(body): Json<serde_json::Value>| {
                    let s = st_sync.clone();
                    async move {
                        let body_str = body.to_string();
                        assert!(!body_str.contains("Dune"), "Server must NEVER see plaintext title");
                        let provided = body["p_auth_key"].as_str().unwrap();
                        let since = body["p_since_seq"].as_i64().unwrap_or(0);
                        let mut g = s.lock().unwrap();
                        if g.auth_key.as_deref() != Some(provided) {
                            return Json(json!({ "ok": false, "error": "INVALID_PIN", "attemptsLeft": 4 }));
                        }
                        if let Some(arr) = body["p_items"].as_array() {
                            for it in arr {
                                g.seq += 1;
                                let id = it["itemId"].as_str().unwrap().to_string();
                                let ct = it["ciphertext"].as_str().unwrap().to_string();
                                let seq = g.seq;
                                if let Some(existing) = g.items.iter_mut().find(|x| x.0 == id) {
                                    existing.1 = ct;
                                    existing.2 = seq;
                                } else {
                                    g.items.push((id, ct, seq));
                                }
                            }
                        }
                        let out: Vec<_> = g
                            .items
                            .iter()
                            .filter(|x| x.2 > since)
                            .map(|x| json!({ "itemId": x.0, "ciphertext": x.1, "itemSeq": x.2 }))
                            .collect();
                        Json(json!({
                            "ok": true,
                            "serverTime": 1800000010,
                            "lastSeq": g.seq,
                            "hasMore": false,
                            "items": out
                        }))
                    }
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });
        let url = format!("http://127.0.0.1:{port}");

        // Device 1 creates encrypted vault with PIN 739104
        let db1 = Database::open_in_memory().unwrap();
        db1.add_to_watchlist(&crate::db::AddWatchlistInput {
            tmdb_id: 438631,
            media_type: "movie".into(),
            title: "Dune".into(),
            poster_path: Some("/d.jpg".into()),
            backdrop_path: None,
            vote_average: Some(7.8),
            release_date: Some("2021-09-15".into()),
        })
        .unwrap();
        let c1 = SyncClient::new(Client::new(), db1.clone());
        let created = c1
            .create_encrypted_vault("maple-cloud-orbit-742", "739104", Some(&url), None)
            .await
            .unwrap();
        assert_eq!(created.pushed_watchlist, 1);

        // Device 2 tries wrong PIN -> rejected
        let db2 = Database::open_in_memory().unwrap();
        let c2 = SyncClient::new(Client::new(), db2.clone());
        let err = c2
            .join_encrypted_vault("maple-cloud-orbit-742", "000000", Some(&url), None)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("Incorrect PIN"));
        assert!(db2.list_watchlist().unwrap().is_empty());

        // Device 2 joins with correct PIN -> pulls & decrypts Dune
        let joined = c2
            .join_encrypted_vault("maple-cloud-orbit-742", "739104", Some(&url), None)
            .await
            .unwrap();
        assert_eq!(joined.pulled_watchlist, 1);
        assert_eq!(db2.list_watchlist().unwrap()[0].title, "Dune");
    }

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
