import { invoke } from "@tauri-apps/api/core";
import type {
  AppSettings,
  Genre,
  HomeFeed,
  MediaDetails,
  MediaSegments,
  MediaType,
  SearchResponse,
  SeasonDetails,
  StreamSource,
  SyncResult,
  WatchHistoryEntry,
  WatchProgress,
  WatchlistItem,
} from "../types/media";

export interface ProxyStats {
  port: number;
  cachedSegments: number;
  cachedBytes: number;
  maxBytes: number;
}

export interface VaultStatus {
  exists: boolean;
  lockedUntil: number;
  kdfIters: number;
}

export interface UpdateCheckResult {
  available: boolean;
  currentVersion: string;
  version: string | null;
  body: string | null;
  date: string | null;
  apkUrl: string | null;
}

export const api = {
  getSettings: () => invoke<AppSettings>("get_settings"),

  updateSetting: (key: string, value: string) =>
    invoke<void>("update_setting", { key, value }),

  updateSettingsBatch: (settings: Record<string, string>) =>
    invoke<void>("update_settings_batch", { settings }),

  upsertWatchProgress: (input: {
    tmdbId: number;
    mediaType: MediaType;
    season: number;
    episode: number;
    positionSecs: number;
    durationSecs: number;
    title?: string | null;
    posterPath?: string | null;
    backdropPath?: string | null;
    episodeTitle?: string | null;
  }) => invoke<WatchProgress>("upsert_watch_progress", { input }),

  getWatchProgress: (
    tmdbId: number,
    mediaType: MediaType,
    season: number,
    episode: number
  ) =>
    invoke<WatchProgress | null>("get_watch_progress", {
      tmdbId,
      mediaType,
      season,
      episode,
    }),

  getShowProgress: (tmdbId: number) =>
    invoke<WatchProgress[]>("get_show_progress", { tmdbId }),

  listContinueWatching: (limit = 24) =>
    invoke<WatchProgress[]>("list_continue_watching", { limit }),

  removeContinueWatching: (tmdbId: number, mediaType: MediaType) =>
    invoke<void>("remove_continue_watching", { tmdbId, mediaType }),

  listWatchlist: () => invoke<WatchlistItem[]>("list_watchlist"),

  addToWatchlist: (input: {
    tmdbId: number;
    mediaType: MediaType;
    title: string;
    posterPath?: string | null;
    backdropPath?: string | null;
    voteAverage?: number | null;
    releaseDate?: string | null;
  }) => invoke<WatchlistItem>("add_to_watchlist", { input }),

  removeFromWatchlist: (tmdbId: number, mediaType: MediaType) =>
    invoke<void>("remove_from_watchlist", { tmdbId, mediaType }),

  isInWatchlist: (tmdbId: number, mediaType: MediaType) =>
    invoke<boolean>("is_in_watchlist", { tmdbId, mediaType }),

  recordWatchHistory: (
    tmdbId: number,
    mediaType: MediaType,
    season: number,
    episode: number
  ) =>
    invoke<void>("record_watch_history", {
      tmdbId,
      mediaType,
      season,
      episode,
    }),

  listWatchHistory: (limit = 50) =>
    invoke<WatchHistoryEntry[]>("list_watch_history", { limit }),

  syncNow: (forceFull = false) =>
    invoke<SyncResult | null>("sync_now", { forceFull }),

  syncCheckVaultStatus: (
    syncCode: string,
    customUrl?: string,
    customKey?: string
  ) =>
    invoke<VaultStatus>("sync_check_vault_status", {
      syncCode,
      customUrl: customUrl?.trim() || null,
      customKey: customKey?.trim() || null,
    }),

  syncCreateEncrypted: (
    syncCode: string,
    pin: string,
    customUrl?: string,
    customKey?: string
  ) =>
    invoke<SyncResult>("sync_create_encrypted", {
      syncCode,
      pin,
      customUrl: customUrl?.trim() || null,
      customKey: customKey?.trim() || null,
    }),

  syncJoinEncrypted: (
    syncCode: string,
    pin: string,
    customUrl?: string,
    customKey?: string
  ) =>
    invoke<SyncResult>("sync_join_encrypted", {
      syncCode,
      pin,
      customUrl: customUrl?.trim() || null,
      customKey: customKey?.trim() || null,
    }),

  tmdbGetHomeFeed: () => invoke<HomeFeed>("tmdb_get_home_feed"),

  tmdbSearch: (params: {
    query: string;
    page?: number;
    mediaType?: MediaType;
    year?: number;
  }) => invoke<SearchResponse>("tmdb_search", params),

  tmdbDiscover: (params: {
    mediaType: MediaType;
    genreId?: number;
    year?: number;
    page?: number;
  }) => invoke<SearchResponse>("tmdb_discover", params),

  tmdbGetGenres: (mediaType: MediaType) =>
    invoke<Genre[]>("tmdb_get_genres", { mediaType }),

  tmdbGetDetails: (tmdbId: number, mediaType: MediaType) =>
    invoke<MediaDetails>("tmdb_get_details", { tmdbId, mediaType }),

  tmdbGetSeason: (tmdbId: number, seasonNumber: number) =>
    invoke<SeasonDetails>("tmdb_get_season", { tmdbId, seasonNumber }),

  clearCaches: () => invoke<void>("clear_caches"),

  resolveStreams: (params: {
    tmdbId: number;
    mediaType: MediaType;
    season?: number;
    episode?: number;
    title?: string;
  }) => invoke<StreamSource[]>("resolve_streams", params),

  getProxyStats: () => invoke<ProxyStats>("get_proxy_stats"),

  getMediaSegments: (params: {
    tmdbId: number;
    mediaType: MediaType;
    season?: number;
    episode?: number;
  }) => invoke<MediaSegments>("get_media_segments", params),

  setPipMode: (enabled: boolean, aspectRatio?: number) =>
    invoke<void>("set_pip_mode", { enabled, aspectRatio }),

  setPipAspectRatio: (aspectRatio: number) =>
    invoke<void>("set_pip_aspect_ratio", { aspectRatio }),

  getPipMode: () => invoke<boolean>("get_pip_mode"),

  restoreFromTray: () => invoke<void>("restore_from_tray"),

  hideToTray: () => invoke<void>("hide_to_tray"),

  getAppVersion: () => invoke<string>("get_app_version"),

  checkForUpdates: () => invoke<UpdateCheckResult>("check_for_updates"),

  installUpdate: () => invoke<void>("install_update"),
};

export function tmdbImageUrl(
  path: string | null | undefined,
  size: "w185" | "w342" | "w500" | "w780" | "w1280" | "original" = "w500"
): string | null {
  if (!path) return null;
  if (path.startsWith("http")) return path;
  return `https://image.tmdb.org/t/p/${size}${path}`;
}
