import { Bookmark, Clock, Film, Tv } from "lucide-react";
import { useEffect, useState } from "react";
import { isTouchPhoneViewport } from "../lib/androidBridge";
import { api } from "../lib/tauri";
import { useAppStore } from "../store/useAppStore";
import type { Genre, MediaItem, MediaType } from "../types/media";
import { MediaCard } from "./MediaCard";

interface CategoryGridViewProps {
  mode: "movies" | "tv" | "mylist";
}

export function CategoryGridView({ mode }: CategoryGridViewProps) {
  const { watchlist, watchHistory, continueWatching, openDetails, catalogVersion } =
    useAppStore();
  const isTouchUi = isTouchPhoneViewport();
  const [genres, setGenres] = useState<Genre[]>([]);
  const [selectedGenre, setSelectedGenre] = useState<number | undefined>(undefined);
  const [items, setItems] = useState<MediaItem[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (mode === "mylist") return;
    const mt: MediaType = mode === "tv" ? "tv" : "movie";
    setSelectedGenre(undefined);
    setPage(1);
    api.tmdbGetGenres(mt).then(setGenres).catch(() => {});
  }, [mode, catalogVersion]);

  useEffect(() => {
    if (mode === "mylist") return;
    const mt: MediaType = mode === "tv" ? "tv" : "movie";
    let cancelled = false;
    setLoading(true);
    api
      .tmdbDiscover({ mediaType: mt, genreId: selectedGenre, page })
      .then((res) => {
        if (cancelled) return;
        setItems((prev) => (page === 1 ? res.results : [...prev, ...res.results]));
        setTotalPages(res.totalPages);
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, selectedGenre, page, catalogVersion]);

  if (mode === "mylist") {
    const mapped: MediaItem[] = watchlist.map((w) => ({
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
    }));

    const titleLookup = new Map<string, string>();
    for (const c of continueWatching) {
      if (c.title) titleLookup.set(`${c.mediaType}-${c.tmdbId}`, c.title);
    }
    for (const w of watchlist) {
      if (w.title) titleLookup.set(`${w.mediaType}-${w.tmdbId}`, w.title);
    }

    return (
      <div className="max-w-[1680px] mx-auto px-4 md:px-10 pt-22 md:pt-24 pb-28 md:pb-16 space-y-12">
        <div className="space-y-6">
          <div className="flex items-baseline gap-3">
            <Bookmark className="w-5 h-5 text-[var(--ff-accent)] self-center" />
            <h1 className="text-2xl md:text-3xl font-semibold tracking-[-0.025em] text-[#FFFFFF]">
              My List
            </h1>
            <span className="text-sm text-[#737373] tabular-nums">{mapped.length}</span>
          </div>

          {mapped.length === 0 ? (
            <div className="py-16 text-center rounded-xl bg-[#141414] border border-[var(--ff-border)] space-y-2">
              <p className="text-[#FFFFFF] font-medium">Your list is empty</p>
              <p className="text-sm text-[#737373]">
                {isTouchUi ? "Tap" : "Click"} &ldquo;My List&rdquo; on any film or series to save it here.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-x-3.5 gap-y-6 sm:gap-x-4">
              {mapped.map((item) => (
                <MediaCard key={`${item.mediaType}-${item.id}`} item={item} fullWidth />
              ))}
            </div>
          )}
        </div>

        <div className="space-y-4">
          <div className="flex items-baseline gap-2.5">
            <Clock className="w-4.5 h-4.5 text-[#737373] self-center" />
            <h2 className="text-lg font-semibold tracking-[-0.015em] text-[#FFFFFF]">
              Watch History
            </h2>
            <span className="text-xs text-[#737373] tabular-nums">{watchHistory.length}</span>
          </div>
          {watchHistory.length === 0 ? (
            <div className="p-6 rounded-xl bg-[#141414] border border-[var(--ff-border)] text-sm text-[#737373]">
              Nothing watched yet. Start a title to log it across your synced devices.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {watchHistory.slice(0, 30).map((entry) => {
                const label =
                  titleLookup.get(`${entry.mediaType}-${entry.tmdbId}`) ||
                  `${entry.mediaType === "tv" ? "Series" : "Film"} #${entry.tmdbId}`;
                const epTag =
                  entry.mediaType === "tv" && entry.season > 0
                    ? `S${entry.season}·E${entry.episode}`
                    : "Film";
                return (
                  <button
                    key={`${entry.id}-${entry.tmdbId}-${entry.watchedAt}`}
                    type="button"
                    onClick={() => openDetails(entry.tmdbId, entry.mediaType)}
                    className="flex items-center justify-between gap-3 px-4 py-3 rounded-lg bg-[#141414] hover:bg-[#1F1F1F] border border-[var(--ff-border)] hover:border-[var(--ff-border-strong)] text-left transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <p className="text-[13px] font-medium text-[#FFFFFF] truncate">{label}</p>
                      <p className="text-[11px] text-[#737373] tabular-nums">
                        {new Date(entry.watchedAt * 1000).toLocaleString()}
                      </p>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-[#1F1F1F] border border-[var(--ff-border)] text-[11px] font-mono text-[#A3A3A3] shrink-0">
                      {epTag}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[1680px] mx-auto px-4 md:px-10 pt-22 md:pt-24 pb-28 md:pb-16 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          {mode === "tv" ? (
            <Tv className="w-5 h-5 text-[var(--ff-accent)]" />
          ) : (
            <Film className="w-5 h-5 text-[var(--ff-accent)]" />
          )}
          <h1 className="text-2xl md:text-3xl font-semibold tracking-[-0.025em] text-[#FFFFFF]">
            {mode === "tv" ? "TV Shows" : "Movies"}
          </h1>
        </div>
      </div>

      {genres.length > 0 && (
        <div
          className="flex items-center gap-4 overflow-x-auto pb-2 border-b border-[var(--ff-border)] no-scrollbar"
          style={{ scrollbarWidth: "none" }}
        >
          <button
            onClick={() => {
              setSelectedGenre(undefined);
              setPage(1);
            }}
            className={`relative pb-2 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
              selectedGenre === undefined
                ? "text-[#FFFFFF]"
                : "text-[#737373] hover:text-[#A3A3A3]"
            }`}
          >
            All Genres
            {selectedGenre === undefined && (
              <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[var(--ff-accent)]" />
            )}
          </button>
          {genres.map((g) => (
            <button
              key={g.id}
              onClick={() => {
                setSelectedGenre(g.id);
                setPage(1);
              }}
              className={`relative pb-2 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                selectedGenre === g.id
                  ? "text-[#FFFFFF]"
                  : "text-[#737373] hover:text-[#A3A3A3]"
              }`}
            >
              {g.name}
              {selectedGenre === g.id && (
                <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[var(--ff-accent)]" />
              )}
            </button>
          ))}
        </div>
      )}

      {loading && page === 1 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-x-3.5 gap-y-6 sm:gap-x-4">
          {Array.from({ length: 14 }).map((_, i) => (
            <div key={i} className="space-y-2 animate-pulse">
              <div className="aspect-[2/3] rounded-lg bg-[#141414] border border-[var(--ff-border)]" />
              <div className="h-3.5 w-3/4 rounded bg-[#FFFFFF]/[0.06]" />
            </div>
          ))}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-x-3.5 gap-y-6 sm:gap-x-4">
            {items.map((item) => (
              <MediaCard key={`${item.mediaType}-${item.id}`} item={item} fullWidth />
            ))}
          </div>

          {page < totalPages && (
            <div className="flex justify-center pt-6">
              <button
                onClick={() => setPage((p) => p + 1)}
                disabled={loading}
                className="px-6 py-2.5 rounded-lg bg-[#141414] hover:bg-[#1F1F1F] border border-[var(--ff-border-strong)] text-sm font-medium text-[#FFFFFF] transition-colors cursor-pointer disabled:opacity-50"
              >
                {loading ? "Loading..." : "Load More"}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
