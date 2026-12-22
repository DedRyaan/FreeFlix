export type MediaType = "movie" | "tv";

export interface MediaItem {
  id: number;
  mediaType: MediaType;
  title: string;
  overview: string;
  posterPath: string | null;
  backdropPath: string | null;
  releaseDate: string | null;
  voteAverage: number;
  genreIds: number[];
  popularity: number;
}

export interface Genre {
  id: number;
  name: string;
}

export interface CastMember {
  id: number;
  name: string;
  character: string | null;
  profilePath: string | null;
}

export interface SeasonSummary {
  id: number;
  seasonNumber: number;
  name: string;
  episodeCount: number;
  posterPath: string | null;
  airDate: string | null;
}

export interface EpisodeInfo {
  id: number;
  episodeNumber: number;
  seasonNumber: number;
  name: string;
  overview: string;
  stillPath: string | null;
  airDate: string | null;
  runtime: number | null;
  voteAverage: number;
}

export interface SeasonDetails {
  id: number;
  seasonNumber: number;
  name: string;
  overview: string;
  episodes: EpisodeInfo[];
}

export interface MediaDetails {
  id: number;
  mediaType: MediaType;
  title: string;
  tagline: string | null;
  overview: string;
  posterPath: string | null;
  backdropPath: string | null;
  releaseDate: string | null;
  voteAverage: number;
  runtime: number | null;
  status: string | null;
  genres: Genre[];
  cast: CastMember[];
  trailerKey: string | null;
  similar: MediaItem[];
  numberOfSeasons: number | null;
  seasons: SeasonSummary[];
}

export interface HomeFeed {
  hero: MediaDetails | null;
  trending: MediaItem[];
  popularMovies: MediaItem[];
  topRatedTv: MediaItem[];
  actionMovies: MediaItem[];
  scifiMovies: MediaItem[];
  comedyMovies: MediaItem[];
  thrillerMovies: MediaItem[];
}

export interface SearchResponse {
  page: number;
  totalPages: number;
  totalResults: number;
  results: MediaItem[];
}

export interface WatchProgress {
  tmdbId: number;
  mediaType: MediaType;
  season: number;
  episode: number;
  positionSecs: number;
  durationSecs: number;
  updatedAt: number;
  completed: boolean;
  title: string | null;
  posterPath: string | null;
  backdropPath: string | null;
  episodeTitle: string | null;
}

export interface WatchlistItem {
  tmdbId: number;
  mediaType: MediaType;
  title: string;
  posterPath: string | null;
  backdropPath: string | null;
  voteAverage: number | null;
  releaseDate: string | null;
  addedAt: number;
}

export interface WatchHistoryEntry {
  id: number;
  tmdbId: number;
  mediaType: MediaType;
  season: number;
  episode: number;
  watchedAt: number;
}

export interface SyncResult {
  syncedAt: number;
  pushedProgress: number;
  pulledProgress: number;
  pushedWatchlist: number;
  pulledWatchlist: number;
  pushedHistory: number;
  pulledHistory: number;
}

export interface SubtitleTrack {
  url: string;
  proxiedUrl: string;
  lang: string;
  label: string;
}

export interface StreamSource {
  url: string;
  proxiedUrl: string;
  tunnelUrl?: string;
  quality: string;
  isHls: boolean;
  sourceType: "hls" | "mp4" | "embed";
  headers: Record<string, string>;
  subtitles: SubtitleTrack[];
  providerName: string;
  latencyMs: number;
  score: number;
}

export interface SegmentWindow {
  startSecs: number;
  endSecs: number;
}

export interface MediaSegments {
  intro: SegmentWindow | null;
  recap: SegmentWindow | null;
  credits: SegmentWindow | null;
  source: string;
}

export interface PrimeWireItem {
  sId: number;
  mediaType: MediaType;
  title: string;
  year: string | null;
  slug: string;
  posterUrl: string | null;
}

export interface PrimeWireServer {
  name: string;
  quality: string | null;
}

export interface PrimeWireDetails {
  sId: number;
  mediaType: MediaType;
  title: string;
  description: string;
  releaseDate: string | null;
  backdropUrl: string | null;
  posterUrl: string | null;
  servers: PrimeWireServer[];
  embedUrl: string;
}

export interface PrimeWireCatalog {
  movies: PrimeWireItem[];
  tvShows: PrimeWireItem[];
}

export interface AppSettings {
  tmdb_api_key: string;
  primewire_domain?: string;
  vidfast_domain?: string;
  vidsrc_domain?: string;
  vidcore_domain?: string;
  vidlink_domain?: string;
  stream_addon_url?: string;
  default_subtitle_lang: string;
  autoplay_next_episode: string;
  auto_skip_intro?: string;
  auto_skip_credits?: string;
  intro_skip_secs?: string;
  preferred_quality: string;
  hardware_acceleration: string;
  proxy_buffer_size_mb: string;
  doh_enabled?: string;
  isp_tunnel_mode?: string;
  has_builtin_tmdb_key?: string;
  update_manifest_url?: string;
  sync_code?: string;
  sync_supabase_url?: string;
  sync_supabase_key?: string;
  sync_last_at?: string;
  [key: string]: string | undefined;
}
