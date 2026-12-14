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
import { PrimeWireView } from "./components/PrimeWireView";
import { SearchModal } from "./components/SearchModal";
import { SettingsModal } from "./components/SettingsModal";
import { HeroSkeleton, RowSkeleton } from "./components/Skeletons";
import { VideoPlayerModal } from "./components/VideoPlayerModal";
import { exitAndroidFullscreenToBrowse } from "./lib/androidBridge";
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
    bootstrap();
  }, [bootstrap]);

  // Android hardware/gesture Back button integration
  useEffect(() => {
    window.__freeflixCanGoBack = Boolean(
      (playerSession && !isMobileMiniPlayer) ||
        selectedMedia ||
        searchOpen ||
        settingsOpen ||
        activeTab !== "home"
    );

    const onAndroidBack = () => {
      const st = useAppStore.getState();
      if (st.playerSession && !st.isMobileMiniPlayer) {
        if (st.selectedMedia || st.searchOpen || st.settingsOpen) {
          // If somehow a modal is layered, dismiss modal first
          if (st.searchOpen) st.setSearchOpen(false);
          else if (st.settingsOpen) st.setSettingsOpen(false);
          else if (st.selectedMedia) st.closeDetails();
          return;
        }
        // Standard mobile convention: Back from fullscreen docks into the in-app Mini-Player
        st.setIsMobileMiniPlayer(true);
        exitAndroidFullscreenToBrowse();
      } else if (st.searchOpen) {
        st.setSearchOpen(false);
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
    activeTab,
    setActiveTab,
    setSearchOpen,
    setSettingsOpen,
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
          ? "h-screen overflow-hidden bg-black text-zinc-100"
          : "min-h-screen bg-[#0B0B0F] text-zinc-100"
      }
    >
      <Navbar />

      {activeTab === "home" && (
        <main className="pb-28 md:pb-20 space-y-8 md:space-y-10">
          {homeLoading && !homeFeed ? (
            <>
              <HeroSkeleton />
              <div className="space-y-10 -mt-12 relative z-20">
                <RowSkeleton />
                <RowSkeleton />
                <RowSkeleton />
              </div>
            </>
          ) : homeError ? (
            <div className="pt-32 px-6 max-w-xl mx-auto text-center space-y-5">
              <div className="w-16 h-16 mx-auto rounded-2xl bg-red-600/15 border border-red-500/30 flex items-center justify-center">
                <KeyRound className="w-8 h-8 text-red-500" />
              </div>
              <h2 className="text-2xl font-bold text-white">
                Connect TMDB to Load Catalog
              </h2>
              <p className="text-sm text-zinc-400 leading-relaxed">
                {homeError}
              </p>
              <div className="flex items-center justify-center gap-3">
                <button
                  onClick={() => setSettingsOpen(true)}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-red-600 hover:bg-red-500 text-white font-semibold text-sm transition-colors cursor-pointer"
                >
                  <Settings className="w-4 h-4" />
                  <span>Open Settings</span>
                </button>
                <button
                  onClick={() => refreshHomeFeed()}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-white/10 hover:bg-white/15 text-white font-semibold text-sm transition-colors cursor-pointer"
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
                className={`space-y-10 relative z-20 ${
                  homeFeed?.hero ? "-mt-10" : "pt-24"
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
      {activeTab === "primewire" && <PrimeWireView />}

      <SearchModal />
      <DetailsModal />
      <SettingsModal />
      <VideoPlayerModal />
    </div>
  );
}
