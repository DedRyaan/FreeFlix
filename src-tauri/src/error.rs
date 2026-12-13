use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("Database error: {0}")]
    Database(#[from] rusqlite::Error),

    #[error("Network error: {0}")]
    Network(#[from] reqwest::Error),

    #[error("TMDB API key is not configured. Add your TMDB API key in Settings.")]
    MissingTmdbKey,

    #[error("TMDB API error ({status}): {message}")]
    TmdbApi { status: u16, message: String },

    #[error("Invalid input: {0}")]
    InvalidInput(String),

    #[error("Not found: {0}")]
    NotFound(String),

    #[error("Stream resolution failed: {0}")]
    StreamResolution(String),

    #[error("Internal error: {0}")]
    Internal(String),
}

#[derive(Serialize)]
struct SerializedError {
    code: &'static str,
    message: String,
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        let code = match self {
            AppError::Database(_) => "DATABASE_ERROR",
            AppError::Network(_) => "NETWORK_ERROR",
            AppError::MissingTmdbKey => "MISSING_TMDB_KEY",
            AppError::TmdbApi { .. } => "TMDB_API_ERROR",
            AppError::InvalidInput(_) => "INVALID_INPUT",
            AppError::NotFound(_) => "NOT_FOUND",
            AppError::StreamResolution(_) => "STREAM_RESOLUTION_ERROR",
            AppError::Internal(_) => "INTERNAL_ERROR",
        };
        SerializedError {
            code,
            message: self.to_string(),
        }
        .serialize(serializer)
    }
}

pub type AppResult<T> = Result<T, AppError>;
