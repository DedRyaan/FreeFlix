import { listen } from "@tauri-apps/api/event";
import { KeyRound, RefreshCw, Settings } from "lucide-react";
import { useEffect, useMemo } from "react";
import { api } from "./lib/tauri";
import { CategoryGridView } from "./components/CategoryGridView";
import { ContinueWatchingRow } from "./components/ContinueWatchingRow";
import { DetailsModal } from "./components/DetailsModal";
import { HeroBillboard } from "./components/HeroBillboard";
import { MediaRow } from "./components/MediaRow";
import { Navbar } from "./components/Navbar";
import { SearchModal } from "./components/SearchModal";
import { SettingsModal } from "./components/SettingsModal";
import { HeroSkeleton, RowSkeleton } from "./components/Skeletons";
import { SyncModal } from "./components/SyncModal";
import { UpdatePrompt } from "./components/UpdatePrompt";
import { VideoPlayerModal } from "./components/VideoPlayerModal";
import {
  consumePendingAndroidSyncCode,
  exitAndroidFullscreenToBrowse,
} from "./lib/androidBridge";
import { useAppStore } from "./store/useAppStore";
import type { MediaItem } from "./types/media";

export default function App() {
  const {
    activeTab,
    setActiveTab,
    bootstrap,
    homeFeed,
    homeLoading,
    homeError,
    refreshHomeFeed,
    watchlist,
    setSettingsOpen,
    settingsOpen,
    syncOpen,
    setSyncOpen,
    syncNotice,
    searchOpen,
    setSearchOpen,
    selectedMedia,
    closeDetails,
    playerSession,
    closePlayer,
    isPipMode,
    isMobileMiniPlayer,
    setIsMobileMiniPlayer,
  } = useAppStore();

  useEffect(() => {
    bootstrap().then(() => {
      const pendingCode = consumePendingAndroidSyncCode();
      if (pendingCode) {
        useAppStore.getState().pairWithCode(pendingCode).catch(() => {});
      }
    });
  }, [bootstrap]);

  // Android QR deep link pairing (`freeflix://sync?code=...`)
  useEffect(() => {
    const onPairCode = (ev: Event) => {
      const detail = (ev as CustomEvent<{ code?: string }>).detail;
      const code = detail?.code?.trim();
      if (!code) return;
      useAppStore.getState().pairWithCode(code).catch(() => {});
    };
    window.addEventListener("freeflix:pair-code", onPairCode);
    return () => {
      window.removeEventListener("freeflix:pair-code", onPairCode);
    };
  }, []);

  // Keep cloud sync & update checks fresh when returning to the app,
  // flush on hide/close, and run a gentle fallback pull every 25s while visible.
  useEffect(() => {
    const onVisibilityOrFocus = () => {
      const st = useAppStore.getState();
      const linked = (st.settings?.sync_code || "").trim().length >= 12;
      if (document.visibilityState === "hidden") {
        if (linked) {
          st.syncCloud(false, true).catch(() => {});
        }
        return;
      }
      const now = Date.now();
      if (linked) {
        st.syncCloud(false, false).catch(() => {});
      }
      if (!st.updateInfo?.available && now - st.lastUpdateCheckAt > 5 * 60_000) {
        st.checkUpdates(true).catch(() => {});
      }
    };
    const onPageHide = () => {
      const st = useAppStore.getState();
      if ((st.settings?.sync_code || "").trim().length >= 12) {
        st.syncCloud(false, true).catch(() => {});
      }
    };
    const pollId = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      const st = useAppStore.getState();
      if ((st.settings?.sync_code || "").trim().length >= 12 && !st.syncLive) {
        st.syncCloud(false, false).catch(() => {});
      }
    }, 20_000);

    document.addEventListener("visibilitychange", onVisibilityOrFocus);
    window.addEventListener("focus", onVisibilityOrFocus);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.clearInterval(pollId);
      document.removeEventListener("visibilitychange", onVisibilityOrFocus);
      window.removeEventListener("focus", onVisibilityOrFocus);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, []);

  // Live download progress events from desktop Tauri updater and Android APK downloader
  useEffect(() => {
    let unlistenProgress: (() => void) | undefined;
    const onAndroidProgress = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{ progress?: number; status?: string; message?: string }>
      ).detail;
      if (!detail) return;
      const pct = typeof detail.progress === "number" ? detail.progress : null;
      if (detail.status === "error") {
        useAppStore.setState({
          updateInstalling: false,
          updateProgress: null,
          updateStatusMessage: detail.message || "Update download failed.",
        });
      } else if (detail.status === "permission") {
        useAppStore.setState({
          updateInstalling: false,
          updateProgress: null,
          updateStatusMessage:
            detail.message || "Allow 'Install unknown apps' to finish updating.",
        });
      } else if (detail.status === "installing" || detail.status === "done") {
        useAppStore.setState({
          updateInstalling: false,
          updateProgress: 100,
          updateStatusMessage: detail.message || "Opening Android installer...",
        });
      } else {
        useAppStore.getState().setUpdateProgress(pct, detail.message);
      }
    };
    window.addEventListener("freeflix:update-progress", onAndroidProgress);

    listen<number>("freeflix://update-progress", (event) => {
      const pct = typeof event.payload === "number" ? event.payload : null;
      useAppStore
        .getState()
        .setUpdateProgress(
          pct,
          pct === 100
            ? "Installing update and restarting..."
            : pct !== null
            ? `Downloading update (${pct}%)...`
            : "Downloading update..."
        );
    })
      .then((fn) => {
        unlistenProgress = fn;
      })
      .catch(() => {});

    return () => {
      window.removeEventListener("freeflix:update-progress", onAndroidProgress);
      unlistenProgress?.();
    };
  }, []);

  // Android hardware/gesture Back button integration
  useEffect(() => {
    window.__freeflixCanGoBack = Boolean(
      (playerSession && !isMobileMiniPlayer) ||
        selectedMedia ||
        searchOpen ||
        settingsOpen ||
        syncOpen ||
        activeTab !== "home"
    );

    const onAndroidBack = () => {
      const st = useAppStore.getState();
      if (st.playerSession && !st.isMobileMiniPlayer) {
        if (st.selectedMedia || st.searchOpen || st.settingsOpen || st.syncOpen) {
          if (st.searchOpen) st.setSearchOpen(false);
          else if (st.syncOpen) st.setSyncOpen(false);
          else if (st.settingsOpen) st.setSettingsOpen(false);
          else if (st.selectedMedia) st.closeDetails();
          return;
        }
        // Standard mobile convention: Back from fullscreen docks into the in-app Mini-Player
        st.setIsMobileMiniPlayer(true);
        exitAndroidFullscreenToBrowse();
      } else if (st.searchOpen) {
        st.setSearchOpen(false);
      } else if (st.syncOpen) {
        st.setSyncOpen(false);
      } else if (st.settingsOpen) {
        st.setSettingsOpen(false);
      } else if (st.selectedMedia) {
        st.closeDetails();
      } else if (st.activeTab !== "home") {
        st.setActiveTab("home");
      }
    };

    window.addEventListener("freeflix:back", onAndroidBack);
    return () => {
      window.removeEventListener("freeflix:back", onAndroidBack);
    };
  }, [
    playerSession,
    isMobileMiniPlayer,
    selectedMedia,
    searchOpen,
    settingsOpen,
    syncOpen,
    activeTab,
    setActiveTab,
    setSearchOpen,
    setSettingsOpen,
    setSyncOpen,
    closeDetails,
    closePlayer,
    setIsMobileMiniPlayer,
  ]);

  // Global PiP + Tray Mode sync (Alt+Shift+Z, tray icon, single-instance relaunch, Android native PiP)
  useEffect(() => {
    let unlistenPip: (() => void) | undefined;
    let unlistenToggle: (() => void) | undefined;

    const onAndroidPipChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ isPip?: boolean }>).detail;
      useAppStore.getState().setIsPipMode(Boolean(detail?.isPip));
    };
    window.addEventListener("freeflix:pip-changed", onAndroidPipChanged);

    listen<boolean>("freeflix://pip-mode", (event) => {
      useAppStore.getState().setIsPipMode(Boolean(event.payload));
    })
      .then((fn) => {
        unlistenPip = fn;
      })
      .catch(() => {});

    listen("freeflix://toggle-pip-shortcut", () => {
      const st = useAppStore.getState();
      if (st.isPipMode) {
        api.setPipMode(false).catch(() => {});
        return;
      }
      if (st.playerSession) {
        api.setPipMode(true).catch(() => {});
        return;
      }
      if (st.continueWatching.length > 0) {
        const recent = st.continueWatching[0];
        st.startPlayback({
          tmdbId: recent.tmdbId,
          mediaType: recent.mediaType,
          title: recent.title ?? "Untitled",
          season: recent.season,
          episode: recent.episode,
          episodeTitle: recent.episodeTitle,
          posterPath: recent.posterPath,
          backdropPath: recent.backdropPath,
          resumePositionSecs: recent.positionSecs,
        }).then(() => api.setPipMode(true).catch(() => {}));
        return;
      }
      if (st.homeFeed?.hero) {
        const hero = st.homeFeed.hero;
        st.startPlayback({
          tmdbId: hero.id,
          mediaType: hero.mediaType,
          title: hero.title,
          season: 1,
          episode: 1,
          posterPath: hero.posterPath,
          backdropPath: hero.backdropPath,
        }).then(() => api.setPipMode(true).catch(() => {}));
        return;
      }
      api.hideToTray().catch(() => {});
    })
      .then((fn) => {
        unlistenToggle = fn;
      })
      .catch(() => {});

    return () => {
      window.removeEventListener("freeflix:pip-changed", onAndroidPipChanged);
      unlistenPip?.();
      unlistenToggle?.();
    };
  }, []);

  const watchlistAsMedia: MediaItem[] = useMemo(
    () =>
      watchlist.map((w) => ({
        id: w.tmdbId,
        mediaType: w.mediaType,
        title: w.title,
        overview: "",
        posterPath: w.posterPath,
        backdropPath: w.backdropPath,
        releaseDate: w.releaseDate,
        voteAverage: w.voteAverage ?? 0,
        genreIds: [],
        popularity: 0,
      })),
    [watchlist]
  );

  return (
    <div
      className={
        isPipMode
          ? "h-screen overflow-hidden bg-black text-[#FFFFFF]"
          : "min-h-screen bg-[#0B0B0B] text-[#FFFFFF]"
      }
    >
      <Navbar />

      {activeTab === "home" && (
        <main className="pb-28 md:pb-20 space-y-8 md:space-y-11">
          {homeLoading && !homeFeed ? (
            <>
              <HeroSkeleton />
              <div className="space-y-10 pt-2 relative z-20">
                <RowSkeleton />
                <RowSkeleton />
                <RowSkeleton />
              </div>
            </>
          ) : homeError ? (
            <div className="pt-32 px-6 max-w-xl mx-auto text-center space-y-5">
              <div className="w-14 h-14 mx-auto rounded-xl bg-[var(--ff-accent-soft)] border border-[var(--ff-accent)]/30 flex items-center justify-center">
                <KeyRound className="w-7 h-7 text-[var(--ff-accent)]" />
              </div>
              <h2 className="text-2xl font-semibold tracking-tight text-[#FFFFFF]">
                Connect TMDB to Load Catalog
              </h2>
              <p className="text-sm text-[#A3A3A3] leading-relaxed">
                {homeError}
              </p>
              <div className="flex items-center justify-center gap-3">
                <button
                  onClick={() => setSettingsOpen(true)}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#FFFFFF] hover:bg-[#E5E5E5] text-[#0B0B0B] font-semibold text-sm transition-colors cursor-pointer"
                >
                  <Settings className="w-4 h-4" />
                  <span>Open Settings</span>
                </button>
                <button
                  onClick={() => refreshHomeFeed()}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#1F1F1F] hover:bg-[#2A2A2A] border border-[var(--ff-border-strong)] text-[#FFFFFF] font-medium text-sm transition-colors cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4" />
                  <span>Retry</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {homeFeed?.hero && <HeroBillboard media={homeFeed.hero} />}

              <div
                className={`space-y-10 md:space-y-12 relative z-20 ${
                  homeFeed?.hero ? "pt-4 sm:pt-2" : "pt-24"
                }`}
              >
                <ContinueWatchingRow />
                {watchlistAsMedia.length > 0 && (
                  <MediaRow title="My Watchlist" items={watchlistAsMedia} />
                )}
                {homeFeed && (
                  <>
                    <MediaRow title="Trending Today" items={homeFeed.trending} />
                    <MediaRow
                      title="Popular Movies"
                      items={homeFeed.popularMovies}
                    />
                    <MediaRow
                      title="Top Rated TV Shows"
                      items={homeFeed.topRatedTv}
                    />
                    <MediaRow
                      title="Action & Adventure"
                      items={homeFeed.actionMovies}
                    />
                    <MediaRow
                      title="Sci-Fi & Cyberpunk"
                      items={homeFeed.scifiMovies}
                    />
                    <MediaRow title="Comedy" items={homeFeed.comedyMovies} />
                    <MediaRow
                      title="Thriller & Suspense"
                      items={homeFeed.thrillerMovies}
                    />
                  </>
                )}
              </div>
            </>
          )}
        </main>
      )}

      {activeTab === "movies" && <CategoryGridView mode="movies" />}
      {activeTab === "tv" && <CategoryGridView mode="tv" />}
      {activeTab === "mylist" && <CategoryGridView mode="mylist" />}

      <SearchModal />
      <DetailsModal />
      <SettingsModal />
      <SyncModal />
      <UpdatePrompt />
      {syncNotice && (
        <div className="fixed bottom-22 md:bottom-8 left-1/2 -translate-x-1/2 z-[70] px-4 py-2 rounded-lg bg-[#FFFFFF] text-[#0B0B0B] text-xs font-semibold shadow-2xl pointer-events-none whitespace-nowrap">
          {syncNotice}
        </div>
      )}
      <VideoPlayerModal />
    </div>
  );
}
