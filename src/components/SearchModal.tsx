import { Film, Search, SlidersHorizontal, Tv, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { isTouchPhoneViewport } from "../lib/androidBridge";
import { api } from "../lib/tauri";
import { useAppStore } from "../store/useAppStore";
import type { Genre, MediaItem, MediaType } from "../types/media";
import { MediaCard } from "./MediaCard";

export function SearchModal() {
  const { searchOpen, setSearchOpen, catalogVersion } = useAppStore();
  const [query, setQuery] = useState("");
  const [mediaFilter, setMediaFilter] = useState<"all" | MediaType>("all");
  const [yearFilter, setYearFilter] = useState<string>("");
  const [genreFilter, setGenreFilter] = useState<number | "">("");
  const [genres, setGenres] = useState<Genre[]>([]);
  const [results, setResults] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const isTouchUi = isTouchPhoneViewport();

  // Global keyboard shortcut: '/' or 'Ctrl+K'
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen(true);
      } else if (e.key === "/" && !isInput && !searchOpen) {
        e.preventDefault();
        setSearchOpen(true);
      } else if (e.key === "Escape" && searchOpen) {
        setSearchOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [searchOpen, setSearchOpen]);

  useEffect(() => {
    if (searchOpen) {
      setTimeout(() => inputRef.current?.focus(), 40);
      api
        .tmdbGetGenres(mediaFilter === "tv" ? "tv" : "movie")
        .then(setGenres)
        .catch(() => {});
    }
  }, [searchOpen, mediaFilter, catalogVersion]);

  // Debounced (250ms) live search or genre/year discovery
  useEffect(() => {
    if (!searchOpen) return;
    const trimmed = query.trim();
    const parsedYear = yearFilter ? Number(yearFilter) : undefined;

    if (!trimmed && !genreFilter && !parsedYear) {
      setResults([]);
      setError(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    const timer = setTimeout(async () => {
      try {
        if (trimmed) {
          const resp = await api.tmdbSearch({
            query: trimmed,
            mediaType: mediaFilter === "all" ? undefined : mediaFilter,
            year: parsedYear && !Number.isNaN(parsedYear) ? parsedYear : undefined,
          });
          let items = resp.results;
          if (genreFilter !== "") {
            items = items.filter((i) => i.genreIds.includes(Number(genreFilter)));
          }
          setResults(items);
        } else {
          const resp = await api.tmdbDiscover({
            mediaType: mediaFilter === "tv" ? "tv" : "movie",
            genreId: genreFilter !== "" ? Number(genreFilter) : undefined,
            year: parsedYear && !Number.isNaN(parsedYear) ? parsedYear : undefined,
          });
          setResults(resp.results);
        }
      } catch (err: unknown) {
        setError(
          typeof err === "object" && err !== null && "message" in err
            ? String((err as { message: unknown }).message)
            : String(err)
        );
      } finally {
        setLoading(false);
      }
    }, 250);

    return () => clearTimeout(timer);
  }, [query, mediaFilter, yearFilter, genreFilter, searchOpen, catalogVersion]);

  const years = useMemo(() => {
    const cur = new Date().getFullYear();
    return Array.from({ length: 45 }, (_, i) => cur - i);
  }, []);

  if (!searchOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xl flex flex-col"
      onClick={() => setSearchOpen(false)}
    >
      <div
        className="w-full max-w-6xl mx-auto mt-3 sm:mt-10 px-3 sm:px-6 flex flex-col max-h-[92vh] sm:max-h-[86vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input Bar */}
        <div className="bg-[#14141A] border border-white/15 rounded-2xl p-3 sm:p-4 shadow-2xl space-y-3">
          <div className="flex items-center gap-2.5 sm:gap-3">
            <Search className="w-5 h-5 text-red-500 shrink-0" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search movies, TV shows, or filter by genre and year..."
              className="w-full bg-transparent text-white placeholder-zinc-500 text-base sm:text-lg focus:outline-none"
            />
            {query && (
              <button
                onClick={() => setQuery("")}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10"
              >
                <X className="w-4 h-4" />
              </button>
            )}
            <button
              onClick={() => setSearchOpen(false)}
              aria-label="Close Search"
              className="px-2.5 sm:px-3 py-1.5 rounded-lg bg-white/8 hover:bg-white/15 text-xs font-medium text-zinc-300 flex items-center gap-1 shrink-0 cursor-pointer"
            >
              {isTouchUi ? (
                <X className="w-4 h-4" />
              ) : (
                <span>ESC</span>
              )}
            </button>
          </div>

          {/* Filter pills */}
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/8 text-xs">
            <span className="flex items-center gap-1.5 text-zinc-400 mr-1">
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Filters:
            </span>

            {(["all", "movie", "tv"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setMediaFilter(t)}
                className={`flex items-center gap-1 px-3 py-1 rounded-full font-medium transition-colors cursor-pointer ${
                  mediaFilter === t
                    ? "bg-red-600 text-white"
                    : "bg-white/8 text-zinc-300 hover:bg-white/14"
                }`}
              >
                {t === "movie" && <Film className="w-3 h-3" />}
                {t === "tv" && <Tv className="w-3 h-3" />}
                <span>{t === "all" ? "All" : t === "movie" ? "Movies" : "TV Shows"}</span>
              </button>
            ))}

            <select
              value={genreFilter}
              onChange={(e) =>
                setGenreFilter(e.target.value ? Number(e.target.value) : "")
              }
              className="px-3 py-1 rounded-full bg-white/8 text-zinc-200 border border-white/10 focus:outline-none"
            >
              <option value="" className="bg-[#14141A]">
                All Genres
              </option>
              {genres.map((g) => (
                <option key={g.id} value={g.id} className="bg-[#14141A]">
                  {g.name}
                </option>
              ))}
            </select>

            <select
              value={yearFilter}
              onChange={(e) => setYearFilter(e.target.value)}
              className="px-3 py-1 rounded-full bg-white/8 text-zinc-200 border border-white/10 focus:outline-none"
            >
              <option value="" className="bg-[#14141A]">
                Any Year
              </option>
              {years.map((y) => (
                <option key={y} value={y} className="bg-[#14141A]">
                  {y}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Results Grid */}
        <div className="mt-5 overflow-y-auto flex-1 pr-1 pb-10">
          {error && (
            <div className="p-4 rounded-xl bg-red-950/50 border border-red-500/30 text-red-200 text-sm">
              {error}
            </div>
          )}

          {loading ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
              {Array.from({ length: 10 }).map((_, idx) => (
                <div
                  key={idx}
                  className="aspect-[2/3] rounded-xl bg-[#14141A] animate-pulse border border-white/5"
                />
              ))}
            </div>
          ) : results.length > 0 ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 sm:gap-4">
              {results.map((item) => (
                <MediaCard key={`${item.mediaType}-${item.id}`} item={item} fullWidth />
              ))}
            </div>
          ) : query.trim() || genreFilter || yearFilter ? (
            <div className="text-center py-20 text-zinc-400 text-sm">
              No titles found matching your search.
            </div>
          ) : (
            <div className="text-center py-20 text-zinc-500 text-sm">
              Type a title or choose a genre/year filter to explore instantly.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
