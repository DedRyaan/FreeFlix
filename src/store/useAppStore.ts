import { create } from "zustand";
import { api } from "../lib/tauri";
import type {
  AppSettings,
  HomeFeed,
  MediaDetails,
  MediaItem,
  MediaType,
  StreamSource,
  WatchProgress,
  WatchlistItem,
} from "../types/media";

export type ActiveTab = "home" | "movies" | "tv" | "mylist" | "primewire";

export interface PlayerSession {
  tmdbId: number;
  mediaType: MediaType;
  title: string;
  season: number;
  episode: number;
  episodeTitle?: string | null;
  posterPath?: string | null;
  backdropPath?: string | null;
  resumePositionSecs: number;
  totalEpisodesInSeason?: number;
  directSources?: StreamSource[];
  nextEpisode?: {
    season: number;
    episode: number;
    title: string;
  } | null;
}

interface AppState {
  activeTab: ActiveTab;
  settings: AppSettings | null;
  homeFeed: HomeFeed | null;
  homeLoading: boolean;
  homeError: string | null;

  continueWatching: WatchProgress[];
  watchlist: WatchlistItem[];

  selectedMedia: { id: number; mediaType: MediaType } | null;
  searchOpen: boolean;
  settingsOpen: boolean;

  playerSession: PlayerSession | null;
  resolvedSources: StreamSource[];
  activeSourceIndex: number;
  resolvingStream: boolean;
  streamError: string | null;
  isPipMode: boolean;
  isMobileMiniPlayer: boolean;

  setActiveTab: (tab: ActiveTab) => void;
  setIsPipMode: (enabled: boolean) => void;
  setIsMobileMiniPlayer: (enabled: boolean) => void;
  openDetails: (id: number, mediaType: MediaType) => void;
  closeDetails: () => void;
  setSearchOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;

  bootstrap: () => Promise<void>;
  refreshHomeFeed: () => Promise<void>;
  refreshUserLists: () => Promise<void>;
  saveSettings: (updates: Record<string, string>) => Promise<void>;

  isWatchlisted: (id: number, mediaType: MediaType) => boolean;
  toggleWatchlist: (item: {
    tmdbId: number;
    mediaType: MediaType;
    title: string;
    posterPath?: string | null;
    backdropPath?: string | null;
    voteAverage?: number | null;
    releaseDate?: string | null;
  }) => Promise<void>;
  removeContinueWatching: (tmdbId: number, mediaType: MediaType) => Promise<void>;

  startPlayback: (session: Omit<PlayerSession, "resumePositionSecs"> & { resumePositionSecs?: number }) => Promise<void>;
  closePlayer: () => void;
  setActiveSourceIndex: (index: number) => void;
  setStreamResolutionResult: (sources: StreamSource[], error: string | null) => void;
  setResolvingStream: (loading: boolean) => void;
}

export const useAppStore = create<AppState>((set, get) => ({
  activeTab: "home",
  settings: null,
  homeFeed: null,
  homeLoading: true,
  homeError: null,

  continueWatching: [],
  watchlist: [],

  selectedMedia: null,
  searchOpen: false,
  settingsOpen: false,

  playerSession: null,
  resolvedSources: [],
  activeSourceIndex: 0,
  resolvingStream: false,
  streamError: null,
  isPipMode: false,
  isMobileMiniPlayer: false,

  setActiveTab: (tab) => set({ activeTab: tab }),
  setIsPipMode: (enabled) => set({ isPipMode: enabled }),
  setIsMobileMiniPlayer: (enabled) => set({ isMobileMiniPlayer: enabled }),
  openDetails: (id, mediaType) => set({ selectedMedia: { id, mediaType } }),
  closeDetails: () => set({ selectedMedia: null }),
  setSearchOpen: (open) => set({ searchOpen: open }),
  setSettingsOpen: (open) => set({ settingsOpen: open }),

  bootstrap: async () => {
    try {
      const [settings, cw, wl] = await Promise.all([
        api.getSettings(),
        api.listContinueWatching(24),
        api.listWatchlist(),
      ]);
      set({ settings, continueWatching: cw, watchlist: wl });
    } catch (err) {
      console.error("Bootstrap error:", err);
    }
    await get().refreshHomeFeed();
  },

  refreshHomeFeed: async () => {
    set({ homeLoading: true, homeError: null });
    try {
      const feed = await api.tmdbGetHomeFeed();
      set({ homeFeed: feed, homeLoading: false, homeError: null });
    } catch (err: unknown) {
      const msg =
        typeof err === "object" && err !== null && "message" in err
          ? String((err as { message: unknown }).message)
          : String(err);
      set({ homeLoading: false, homeError: msg });
    }
  },

  refreshUserLists: async () => {
    try {
      const [cw, wl] = await Promise.all([
        api.listContinueWatching(24),
        api.listWatchlist(),
      ]);
      set({ continueWatching: cw, watchlist: wl });
    } catch (err) {
      console.error("Failed to refresh user lists:", err);
    }
  },

  saveSettings: async (updates) => {
    await api.updateSettingsBatch(updates);
    const settings = await api.getSettings();
    set({ settings });
    if ("tmdb_api_key" in updates) {
      await get().refreshHomeFeed();
    }
  },

  isWatchlisted: (id, mediaType) =>
    get().watchlist.some((w) => w.tmdbId === id && w.mediaType === mediaType),

  toggleWatchlist: async (item) => {
    const exists = get().isWatchlisted(item.tmdbId, item.mediaType);
    const prev = get().watchlist;

    // Optimistic update
    if (exists) {
      set({
        watchlist: prev.filter(
          (w) => !(w.tmdbId === item.tmdbId && w.mediaType === item.mediaType)
        ),
      });
      try {
        await api.removeFromWatchlist(item.tmdbId, item.mediaType);
      } catch {
        set({ watchlist: prev });
      }
    } else {
      const optimistic: WatchlistItem = {
        tmdbId: item.tmdbId,
        mediaType: item.mediaType,
        title: item.title,
        posterPath: item.posterPath ?? null,
        backdropPath: item.backdropPath ?? null,
        voteAverage: item.voteAverage ?? null,
        releaseDate: item.releaseDate ?? null,
        addedAt: Math.floor(Date.now() / 1000),
      };
      set({ watchlist: [optimistic, ...prev] });
      try {
        await api.addToWatchlist(item);
      } catch {
        set({ watchlist: prev });
      }
    }
  },

  removeContinueWatching: async (tmdbId, mediaType) => {
    const prev = get().continueWatching;
    set({
      continueWatching: prev.filter(
        (c) => !(c.tmdbId === tmdbId && c.mediaType === mediaType)
      ),
    });
    try {
      await api.removeContinueWatching(tmdbId, mediaType);
    } catch {
      set({ continueWatching: prev });
    }
  },

  startPlayback: async (session) => {
    let resumeSecs = session.resumePositionSecs ?? 0;
    if (resumeSecs === 0) {
      try {
        const existing = await api.getWatchProgress(
          session.tmdbId,
          session.mediaType,
          session.season,
          session.episode
        );
        if (existing && !existing.completed && existing.positionSecs > 5) {
          resumeSecs = existing.positionSecs;
        }
      } catch {
        // Ignore progress lookup failure
      }
    }

    api
      .recordWatchHistory(
        session.tmdbId,
        session.mediaType,
        session.season,
        session.episode
      )
      .catch(() => {});

    set({
      selectedMedia: null,
      searchOpen: false,
      playerSession: {
        ...session,
        resumePositionSecs: resumeSecs,
      },
      resolvedSources: session.directSources ?? [],
      activeSourceIndex: 0,
      resolvingStream: !(session.directSources && session.directSources.length > 0),
      streamError: null,
      isMobileMiniPlayer: false,
    });
  },

  closePlayer: () => {
    const wasPip = get().isPipMode;
    set({
      playerSession: null,
      resolvedSources: [],
      activeSourceIndex: 0,
      resolvingStream: false,
      streamError: null,
      isPipMode: false,
      isMobileMiniPlayer: false,
    });
    if (wasPip) {
      api.setPipMode(false).catch(() => {});
    }
    get().refreshUserLists();
  },

  setActiveSourceIndex: (index) => set({ activeSourceIndex: index }),
  setStreamResolutionResult: (sources, error) =>
    set({
      resolvedSources: sources,
      activeSourceIndex: 0,
      resolvingStream: false,
      streamError: error,
    }),
  setResolvingStream: (loading) => set({ resolvingStream: loading }),
}));

export function mediaDetailsToItem(d: MediaDetails): MediaItem {
  return {
    id: d.id,
    mediaType: d.mediaType,
    title: d.title,
    overview: d.overview,
    posterPath: d.posterPath,
    backdropPath: d.backdropPath,
    releaseDate: d.releaseDate,
    voteAverage: d.voteAverage,
    genreIds: d.genres.map((g) => g.id),
    popularity: 0,
  };
}
