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
      <div className="max-w-[1680px] mx-auto px-4 md:px-10 pt-20 md:pt-24 pb-28 md:pb-16 space-y-10">
        <div className="space-y-6">
          <div className="flex items-center gap-3">
            <Bookmark className="w-6 h-6 text-red-500" />
            <h1 className="text-2xl md:text-3xl font-extrabold text-white">My List</h1>
            <span className="text-sm text-zinc-400">({mapped.length})</span>
          </div>

          {mapped.length === 0 ? (
            <div className="py-16 text-center rounded-2xl bg-[#14141A] border border-white/6 space-y-2">
              <p className="text-zinc-300 font-semibold">Your watchlist is empty</p>
              <p className="text-sm text-zinc-500">
                {isTouchUi ? "Tap" : "Click"} &ldquo;+ My List&rdquo; on any movie or series to save it here for instant access.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-3 sm:gap-4">
              {mapped.map((item) => (
                <MediaCard key={`${item.mediaType}-${item.id}`} item={item} fullWidth />
              ))}
            </div>
          )}
        </div>

        <div className="space-y-4">
          <div className="flex items-center gap-2.5">
            <Clock className="w-5 h-5 text-zinc-400" />
            <h2 className="text-xl font-bold text-white">Watch History</h2>
            <span className="text-xs text-zinc-500">({watchHistory.length})</span>
          </div>
          {watchHistory.length === 0 ? (
            <div className="p-6 rounded-2xl bg-[#14141A] border border-white/6 text-sm text-zinc-500">
              No watch history yet. Play a title to start logging across synced devices.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {watchHistory.slice(0, 30).map((entry) => {
                const label =
                  titleLookup.get(`${entry.mediaType}-${entry.tmdbId}`) ||
                  `${entry.mediaType === "tv" ? "Series" : "Movie"} #${entry.tmdbId}`;
                const epTag =
                  entry.mediaType === "tv" && entry.season > 0
                    ? `S${entry.season}·E${entry.episode}`
                    : "Movie";
                return (
                  <button
                    key={`${entry.id}-${entry.tmdbId}-${entry.watchedAt}`}
                    type="button"
                    onClick={() => openDetails(entry.tmdbId, entry.mediaType)}
                    className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-[#14141A] hover:bg-white/8 border border-white/8 text-left transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-white truncate">{label}</p>
                      <p className="text-[11px] text-zinc-500">
                        {new Date(entry.watchedAt * 1000).toLocaleString()}
                      </p>
                    </div>
                    <span className="px-2 py-0.5 rounded-md bg-white/10 text-[11px] font-mono text-zinc-200 shrink-0">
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
    <div className="max-w-[1680px] mx-auto px-4 md:px-10 pt-20 md:pt-24 pb-28 md:pb-16 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          {mode === "tv" ? (
            <Tv className="w-6 h-6 text-red-500" />
          ) : (
            <Film className="w-6 h-6 text-red-500" />
          )}
          <h1 className="text-2xl md:text-3xl font-extrabold text-white">
            {mode === "tv" ? "TV Shows" : "Movies"}
          </h1>
        </div>
      </div>

      {genres.length > 0 && (
        <div
          className="flex items-center gap-2 overflow-x-auto pb-2"
          style={{ scrollbarWidth: "none" }}
        >
          <button
            onClick={() => {
              setSelectedGenre(undefined);
              setPage(1);
            }}
            className={`px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
              selectedGenre === undefined
                ? "bg-white text-black"
                : "bg-white/8 text-zinc-300 hover:bg-white/15"
            }`}
          >
            All Genres
          </button>
          {genres.map((g) => (
            <button
              key={g.id}
              onClick={() => {
                setSelectedGenre(g.id);
                setPage(1);
              }}
              className={`px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                selectedGenre === g.id
                  ? "bg-red-600 text-white"
                  : "bg-white/8 text-zinc-300 hover:bg-white/15"
              }`}
            >
              {g.name}
            </button>
          ))}
        </div>
      )}

      {loading && page === 1 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-4">
          {Array.from({ length: 14 }).map((_, i) => (
            <div
              key={i}
              className="aspect-[2/3] rounded-xl bg-[#14141A] animate-pulse border border-white/5"
            />
          ))}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-3 sm:gap-4">
            {items.map((item) => (
              <MediaCard key={`${item.mediaType}-${item.id}`} item={item} fullWidth />
            ))}
          </div>

          {page < totalPages && (
            <div className="flex justify-center pt-6">
              <button
                onClick={() => setPage((p) => p + 1)}
                disabled={loading}
                className="px-6 py-2.5 rounded-lg bg-white/10 hover:bg-white/18 border border-white/12 text-sm font-semibold text-white transition-colors cursor-pointer disabled:opacity-50"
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
