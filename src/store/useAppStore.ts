import { create } from "zustand";
import {
  downloadAndInstallAndroidApk,
  isAndroidPlatform,
} from "../lib/androidBridge";
import { extractSyncCode } from "../lib/syncCode";
import { syncRealtime } from "../lib/syncRealtime";
import { api, type UpdateCheckResult } from "../lib/tauri";
import type {
  AppSettings,
  HomeFeed,
  MediaDetails,
  MediaItem,
  MediaType,
  StreamSource,
  SyncResult,
  WatchHistoryEntry,
  WatchProgress,
  WatchlistItem,
} from "../types/media";

export type ActiveTab = "home" | "movies" | "tv" | "mylist";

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

let autoSyncTimer: number | null = null;
let updateRetryTimer: number | null = null;
let updateRetryCount = 0;
let syncQueued = false;
let queuedBroadcast = false;
let queuedForceFull = false;

function formatError(err: unknown): string {
  return typeof err === "object" && err !== null && "message" in err
    ? String((err as { message: unknown }).message)
    : String(err);
}

interface AppState {
  activeTab: ActiveTab;
  settings: AppSettings | null;
  homeFeed: HomeFeed | null;
  homeLoading: boolean;
  homeError: string | null;
  catalogVersion: number;

  continueWatching: WatchProgress[];
  watchlist: WatchlistItem[];
  watchHistory: WatchHistoryEntry[];

  syncing: boolean;
  syncLive: boolean;
  syncOpen: boolean;
  pendingPairCode: string | null;
  syncNotice: string | null;
  lastSyncError: string | null;
  lastSyncResult: SyncResult | null;

  updateInfo: UpdateCheckResult | null;
  dismissedUpdateVersion: string | null;
  updateChecking: boolean;
  updateInstalling: boolean;
  updateProgress: number | null;
  updateStatusMessage: string | null;
  lastUpdateCheckAt: number;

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
  setSyncOpen: (open: boolean) => void;
  setPendingPairCode: (code: string | null) => void;
  setSyncNotice: (msg: string | null) => void;

  bootstrap: () => Promise<void>;
  refreshHomeFeed: () => Promise<void>;
  refreshUserLists: () => Promise<void>;
  saveSettings: (updates: Record<string, string>) => Promise<void>;

  syncCloud: (forceFull?: boolean, broadcast?: boolean) => Promise<SyncResult | null>;
  pairWithCode: (rawCode: string, customUrl?: string, customKey?: string) => Promise<boolean>;
  createEncryptedSync: (
    syncCode: string,
    pin: string,
    customUrl?: string,
    customKey?: string
  ) => Promise<boolean>;
  joinEncryptedSync: (
    rawCode: string,
    pin: string,
    customUrl?: string,
    customKey?: string
  ) => Promise<boolean>;
  unlinkSync: () => Promise<void>;
  scheduleAutoSync: (delayMs?: number, broadcast?: boolean) => void;

  checkUpdates: (silent?: boolean) => Promise<UpdateCheckResult | null>;
  dismissUpdate: () => void;
  setUpdateProgress: (pct: number | null, message?: string | null) => void;
  installAvailableUpdate: () => Promise<void>;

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

  startPlayback: (
    session: Omit<PlayerSession, "resumePositionSecs"> & { resumePositionSecs?: number }
  ) => Promise<void>;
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
  catalogVersion: 0,

  continueWatching: [],
  watchlist: [],
  watchHistory: [],

  syncing: false,
  syncLive: false,
  syncOpen: false,
  pendingPairCode: null,
  syncNotice: null,
  lastSyncError: null,
  lastSyncResult: null,

  updateInfo: null,
  dismissedUpdateVersion: null,
  updateChecking: false,
  updateInstalling: false,
  updateProgress: null,
  updateStatusMessage: null,
  lastUpdateCheckAt: 0,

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
  setSyncOpen: (open) => set({ syncOpen: open }),
  setPendingPairCode: (code) => set({ pendingPairCode: code }),
  setSyncNotice: (msg) => set({ syncNotice: msg }),

  bootstrap: async () => {
    try {
      const [settings, cw, wl, hist] = await Promise.all([
        api.getSettings(),
        api.listContinueWatching(24),
        api.listWatchlist(),
        api.listWatchHistory(60).catch(() => [] as WatchHistoryEntry[]),
      ]);
      set({ settings, continueWatching: cw, watchlist: wl, watchHistory: hist });
      if ((settings.sync_code || "").trim().length >= 12) {
        syncRealtime.connect({
          syncCode: settings.sync_code || "",
          supabaseUrl: settings.sync_supabase_url,
          supabaseKey: settings.sync_supabase_key,
          onRemoteHint: () => {
            get().syncCloud(false, false).catch(() => {});
          },
          onReconnect: () => {
            get().syncCloud(false, false).catch(() => {});
          },
          onStatusChange: (connected) => {
            set({ syncLive: connected });
          },
        });
        get().syncCloud(false, false).catch(() => {});
      } else {
        syncRealtime.disconnect();
      }
    } catch (err) {
      console.error("Bootstrap error:", err);
    }
    // Check for updates immediately in parallel (don't block behind slow mobile Home Feed loading).
    get().checkUpdates(true).catch(() => {});
    await get().refreshHomeFeed();
  },

  refreshHomeFeed: async () => {
    set({ homeLoading: true, homeError: null });
    try {
      const feed = await api.tmdbGetHomeFeed();
      set({ homeFeed: feed, homeLoading: false, homeError: null });
    } catch (err: unknown) {
      set({ homeLoading: false, homeError: formatError(err) });
    }
  },

  refreshUserLists: async () => {
    try {
      const [cw, wl, hist] = await Promise.all([
        api.listContinueWatching(24),
        api.listWatchlist(),
        api.listWatchHistory(60).catch(() => [] as WatchHistoryEntry[]),
      ]);
      set({ continueWatching: cw, watchlist: wl, watchHistory: hist });
    } catch (err) {
      console.error("Failed to refresh user lists:", err);
    }
  },

  saveSettings: async (updates) => {
    await api.updateSettingsBatch(updates);
    const settings = await api.getSettings();
    const catalogChanged = "tmdb_api_key" in updates || "doh_enabled" in updates;
    const syncChanged =
      "sync_code" in updates ||
      "sync_supabase_url" in updates ||
      "sync_supabase_key" in updates;

    set((state) => ({
      settings,
      catalogVersion: catalogChanged ? state.catalogVersion + 1 : state.catalogVersion,
    }));

    if (catalogChanged) {
      await get().refreshHomeFeed();
    }
    if (syncChanged) {
      if ((settings.sync_code || "").trim().length >= 12) {
        syncRealtime.connect({
          syncCode: settings.sync_code || "",
          supabaseUrl: settings.sync_supabase_url,
          supabaseKey: settings.sync_supabase_key,
          onRemoteHint: () => {
            get().syncCloud(false, false).catch(() => {});
          },
          onReconnect: () => {
            get().syncCloud(false, false).catch(() => {});
          },
          onStatusChange: (connected) => {
            set({ syncLive: connected });
          },
        });
        get().syncCloud(true, true).catch(() => {});
      } else {
        syncRealtime.disconnect();
      }
    }
  },

  syncCloud: async (forceFull = false, broadcast = false) => {
    const code = (get().settings?.sync_code || "").trim();
    if (!code || code.length < 12) return null;
    if (get().syncing) {
      syncQueued = true;
      queuedBroadcast = queuedBroadcast || broadcast;
      queuedForceFull = queuedForceFull || forceFull;
      return null;
    }

    set({ syncing: true, lastSyncError: null });
    try {
      const res = await api.syncNow(forceFull);
      const settings = await api.getSettings().catch(() => get().settings);
      await get().refreshUserLists();
      set({
        syncing: false,
        lastSyncError: null,
        lastSyncResult: res,
        settings,
      });
      if (broadcast && res) {
        syncRealtime.notifyPeers();
      }
      if (syncQueued) {
        const nextFull = queuedForceFull;
        const nextBcast = queuedBroadcast;
        syncQueued = false;
        queuedForceFull = false;
        queuedBroadcast = false;
        get().syncCloud(nextFull, nextBcast).catch(() => {});
      }
      return res;
    } catch (err: unknown) {
      syncQueued = false;
      queuedForceFull = false;
      queuedBroadcast = false;
      set({ syncing: false, lastSyncError: formatError(err) });
      return null;
    }
  },

  scheduleAutoSync: (delayMs = 150, broadcast = true) => {
    const code = (get().settings?.sync_code || "").trim();
    if (!code || code.length < 12) return;
    if (autoSyncTimer) window.clearTimeout(autoSyncTimer);
    autoSyncTimer = window.setTimeout(() => {
      autoSyncTimer = null;
      get().syncCloud(false, broadcast).catch(() => {});
    }, delayMs);
  },

  createEncryptedSync: async (syncCode, pin, customUrl, customKey) => {
    const code = extractSyncCode(syncCode);
    set({ syncing: true, lastSyncError: null });
    try {
      const res = await api.syncCreateEncrypted(code, pin, customUrl, customKey);
      const settings = await api.getSettings();
      await get().refreshUserLists();
      syncRealtime.connect({
        syncCode: code,
        supabaseUrl: settings?.sync_supabase_url,
        supabaseKey: settings?.sync_supabase_key,
        onRemoteHint: () => {
          get().syncCloud(false, false).catch(() => {});
        },
        onReconnect: () => {
          get().syncCloud(false, false).catch(() => {});
        },
        onStatusChange: (connected) => {
          set({ syncLive: connected });
        },
      });
      syncRealtime.notifyPeers();
      set({
        syncing: false,
        lastSyncError: null,
        lastSyncResult: res,
        settings,
        syncNotice: "Encrypted sync created & protected with your PIN!",
      });
      window.setTimeout(() => {
        if (get().syncNotice === "Encrypted sync created & protected with your PIN!") {
          set({ syncNotice: null });
        }
      }, 4000);
      return true;
    } catch (err: unknown) {
      set({ syncing: false, lastSyncError: formatError(err) });
      return false;
    }
  },

  joinEncryptedSync: async (rawCode, pin, customUrl, customKey) => {
    const code = extractSyncCode(rawCode);
    set({ syncing: true, lastSyncError: null });
    try {
      const res = await api.syncJoinEncrypted(code, pin, customUrl, customKey);
      const settings = await api.getSettings();
      await get().refreshUserLists();
      syncRealtime.connect({
        syncCode: code,
        supabaseUrl: settings?.sync_supabase_url,
        supabaseKey: settings?.sync_supabase_key,
        onRemoteHint: () => {
          get().syncCloud(false, false).catch(() => {});
        },
        onReconnect: () => {
          get().syncCloud(false, false).catch(() => {});
        },
        onStatusChange: (connected) => {
          set({ syncLive: connected });
        },
      });
      syncRealtime.notifyPeers();
      set({
        syncing: false,
        lastSyncError: null,
        lastSyncResult: res,
        settings,
        pendingPairCode: null,
        syncNotice: "PIN verified — encrypted devices linked!",
      });
      window.setTimeout(() => {
        if (get().syncNotice === "PIN verified — encrypted devices linked!") {
          set({ syncNotice: null });
        }
      }, 4000);
      return true;
    } catch (err: unknown) {
      set({ syncing: false, lastSyncError: formatError(err) });
      return false;
    }
  },

  pairWithCode: async (rawCode, customUrl, customKey) => {
    const code = extractSyncCode(rawCode);
    if (code.length < 12 || code.length > 128) {
      set({
        lastSyncError: "Enter a valid Sync Code (12–128 characters) or pairing link.",
      });
      return false;
    }
    // Safety guard: never allow joining a PIN-protected v2 vault without verifying the PIN first.
    const status = await api
      .syncCheckVaultStatus(code, customUrl, customKey)
      .catch(() => null);
    if (status?.exists) {
      set({
        syncing: false,
        pendingPairCode: code,
        syncOpen: true,
        lastSyncError: null,
      });
      return false;
    }

    const updates: Record<string, string> = {
      sync_code: code,
      sync_mode: "v1",
      sync_auth_key: "",
      sync_enc_key: "",
      sync_last_at: "0",
      sync_last_seq: "0",
    };
    if (customUrl !== undefined) updates.sync_supabase_url = customUrl.trim();
    if (customKey !== undefined) updates.sync_supabase_key = customKey.trim();

    set({ syncing: true, lastSyncError: null });
    try {
      await api.updateSettingsBatch(updates);
      const settings = await api.getSettings();
      set({ settings });
      const res = await api.syncNow(true);
      const refreshedSettings = await api.getSettings().catch(() => settings);
      await get().refreshUserLists();
      syncRealtime.connect({
        syncCode: code,
        supabaseUrl: refreshedSettings?.sync_supabase_url,
        supabaseKey: refreshedSettings?.sync_supabase_key,
        onRemoteHint: () => {
          get().syncCloud(false, false).catch(() => {});
        },
        onReconnect: () => {
          get().syncCloud(false, false).catch(() => {});
        },
        onStatusChange: (connected) => {
          set({ syncLive: connected });
        },
      });
      syncRealtime.notifyPeers();
      set({
        syncing: false,
        lastSyncError: null,
        lastSyncResult: res,
        settings: refreshedSettings,
        syncNotice: "Devices linked & synced!",
      });
      window.setTimeout(() => {
        if (get().syncNotice === "Devices linked & synced!") {
          set({ syncNotice: null });
        }
      }, 4000);
      return true;
    } catch (err: unknown) {
      set({ syncing: false, lastSyncError: formatError(err) });
      return false;
    }
  },

  unlinkSync: async () => {
    if (autoSyncTimer) {
      window.clearTimeout(autoSyncTimer);
      autoSyncTimer = null;
    }
    syncQueued = false;
    queuedBroadcast = false;
    queuedForceFull = false;
    syncRealtime.disconnect();
    await api.updateSettingsBatch({
      sync_code: "",
      sync_mode: "v1",
      sync_auth_key: "",
      sync_enc_key: "",
      sync_last_at: "0",
      sync_last_seq: "0",
    });
    const settings = await api.getSettings();
    set({
      settings,
      syncing: false,
      lastSyncError: null,
      lastSyncResult: null,
      syncNotice: "Sync unlinked. Local watch data kept.",
    });
    window.setTimeout(() => {
      if (get().syncNotice === "Sync unlinked. Local watch data kept.") {
        set({ syncNotice: null });
      }
    }, 3500);
  },

  checkUpdates: async (silent = false) => {
    if (get().updateChecking) return null;
    if (updateRetryTimer !== null) {
      window.clearTimeout(updateRetryTimer);
      updateRetryTimer = null;
    }
    if (!silent) {
      updateRetryCount = 0;
    }
    set({
      updateChecking: true,
      updateStatusMessage: silent ? get().updateStatusMessage : null,
    });
    try {
      const res = await api.checkForUpdates();
      updateRetryCount = 0;
      set({
        updateChecking: false,
        updateInfo: res,
        lastUpdateCheckAt: Date.now(),
        updateStatusMessage:
          !res.available && !silent
            ? `You are on the latest version (v${res.currentVersion}).`
            : res.available
            ? null
            : get().updateStatusMessage,
      });
      return res;
    } catch (err: unknown) {
      set({
        updateChecking: false,
        updateStatusMessage: silent ? get().updateStatusMessage : formatError(err),
        updateInfo: silent ? get().updateInfo : null,
      });
      // On mobile cold-start (e.g. LTE waking up), retry silent checks shortly without
      // stamping lastUpdateCheckAt so the prompt appears automatically without opening Settings.
      if (silent && updateRetryCount < 2) {
        const delayMs = updateRetryCount === 0 ? 4000 : 10000;
        updateRetryCount += 1;
        updateRetryTimer = window.setTimeout(() => {
          updateRetryTimer = null;
          if (!get().updateInfo?.available) {
            get().checkUpdates(true).catch(() => {});
          }
        }, delayMs);
      }
      return null;
    }
  },

  dismissUpdate: () => {
    const ver = get().updateInfo?.version ?? null;
    set({ dismissedUpdateVersion: ver });
  },

  setUpdateProgress: (pct, message) => {
    set((state) => ({
      updateProgress: pct,
      updateStatusMessage: message !== undefined ? message : state.updateStatusMessage,
      updateInstalling: pct !== null && pct < 100 ? true : pct === 100 ? false : state.updateInstalling,
    }));
  },

  installAvailableUpdate: async () => {
    const info = get().updateInfo;
    if (isAndroidPlatform()) {
      const targetVer = info?.version ? `v${info.version.replace(/^v/, "")}` : "latest";
      const apkUrl =
        info?.apkUrl ||
        (targetVer === "latest"
          ? "https://github.com/DedRyaan/FreeFlix/releases/latest/download/FreeFlix_android_arm64.apk"
          : `https://github.com/DedRyaan/FreeFlix/releases/download/${targetVer}/FreeFlix_android_arm64.apk`);
      set({
        updateInstalling: true,
        updateProgress: 0,
        updateStatusMessage: "Starting APK download...",
      });
      const ok = downloadAndInstallAndroidApk(apkUrl);
      if (!ok) {
        set({
          updateInstalling: false,
          updateProgress: null,
          updateStatusMessage: "Could not start Android APK update download.",
        });
      }
      return;
    }

    set({
      updateInstalling: true,
      updateProgress: 0,
      updateStatusMessage: "Downloading and verifying signed update...",
    });
    try {
      await api.installUpdate();
    } catch (err: unknown) {
      set({
        updateInstalling: false,
        updateProgress: null,
        updateStatusMessage: formatError(err),
      });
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
        get().scheduleAutoSync();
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
        get().scheduleAutoSync();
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
      get().scheduleAutoSync();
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
      .then(() => get().scheduleAutoSync(100, true))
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
    get().scheduleAutoSync(100, true);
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
