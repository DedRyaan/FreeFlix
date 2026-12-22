import { ArrowUpRight, Film, Search, Tv, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { isTouchPhoneViewport } from "../lib/androidBridge";
import { api } from "../lib/tauri";
import { useAppStore } from "../store/useAppStore";
import type { Genre, MediaItem, MediaType } from "../types/media";
import { MediaCard } from "./MediaCard";

export function SearchModal() {
  const { searchOpen, setSearchOpen, catalogVersion, homeFeed } = useAppStore();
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

  // Debounced (220ms) live search or genre/year discovery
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
    }, 220);

    return () => clearTimeout(timer);
  }, [query, mediaFilter, yearFilter, genreFilter, searchOpen, catalogVersion]);

  const years = useMemo(() => {
    const cur = new Date().getFullYear();
    return Array.from({ length: 45 }, (_, i) => cur - i);
  }, []);

  if (!searchOpen) return null;

  const hasActiveQuery = Boolean(query.trim() || genreFilter || yearFilter);
  const trendingSuggestions = (homeFeed?.trending ?? []).slice(0, 12);
  const quickGenres = genres.slice(0, 8);

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0B0B0B]/[0.97] backdrop-blur-2xl flex flex-col pt-safe"
      onClick={() => setSearchOpen(false)}
    >
      <div
        className="w-full max-w-6xl mx-auto px-4 sm:px-8 pt-6 sm:pt-12 flex flex-col flex-1 min-h-0"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Minimal editorial bottom-hairline search bar */}
        <div className="shrink-0 space-y-4">
          <div className="flex items-center gap-3 sm:gap-4 pb-3 border-b border-[var(--ff-border-strong)] focus-within:border-[var(--ff-accent)] transition-colors">
            <Search className="w-5 h-5 sm:w-6 sm:h-6 text-[var(--ff-accent)] shrink-0" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search films, series..."
              className="w-full min-w-0 bg-transparent text-[#FFFFFF] placeholder-[#737373] text-xl sm:text-3xl font-medium tracking-[-0.02em] focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  inputRef.current?.focus();
                }}
                className="text-xs font-medium text-[#A3A3A3] hover:text-[#FFFFFF] px-2 py-1 rounded cursor-pointer shrink-0"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              onClick={() => setSearchOpen(false)}
              aria-label="Close Search"
              className="p-2 rounded-lg text-[#A3A3A3] hover:text-[#FFFFFF] hover:bg-[#FFFFFF]/[0.07] transition-colors shrink-0 cursor-pointer flex items-center gap-1.5"
            >
              {isTouchUi ? (
                <X className="w-5 h-5" />
              ) : (
                <>
                  <kbd className="text-[11px] font-mono">ESC</kbd>
                  <X className="w-4 h-4" />
                </>
              )}
            </button>
          </div>

          {/* Clean underline filter strip */}
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-5">
              {(["all", "movie", "tv"] as const).map((t) => {
                const active = mediaFilter === t;
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setMediaFilter(t)}
                    className={`relative pb-1.5 flex items-center gap-1.5 font-medium transition-colors cursor-pointer ${
                      active
                        ? "text-[#FFFFFF]"
                        : "text-[#737373] hover:text-[#A3A3A3]"
                    }`}
                  >
                    {t === "movie" && <Film className="w-3.5 h-3.5" />}
                    {t === "tv" && <Tv className="w-3.5 h-3.5" />}
                    <span>
                      {t === "all" ? "All" : t === "movie" ? "Films" : "Series"}
                    </span>
                    {active && (
                      <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[var(--ff-accent)]" />
                    )}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2.5">
              <select
                value={genreFilter}
                onChange={(e) =>
                  setGenreFilter(e.target.value ? Number(e.target.value) : "")
                }
                className="px-2.5 py-1.5 rounded-md bg-[#141414] border border-[var(--ff-border)] text-[#D4D4D4] text-xs focus:outline-none focus:border-[var(--ff-accent)]"
              >
                <option value="" className="bg-[#141414]">
                  All genres
                </option>
                {genres.map((g) => (
                  <option key={g.id} value={g.id} className="bg-[#141414]">
                    {g.name}
                  </option>
                ))}
              </select>

              <select
                value={yearFilter}
                onChange={(e) => setYearFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded-md bg-[#141414] border border-[var(--ff-border)] text-[#D4D4D4] text-xs tabular-nums focus:outline-none focus:border-[var(--ff-accent)]"
              >
                <option value="" className="bg-[#141414]">
                  Any year
                </option>
                {years.map((y) => (
                  <option key={y} value={y} className="bg-[#141414]">
                    {y}
                  </option>
                ))}
              </select>

              {hasActiveQuery && !loading && results.length > 0 && (
                <span className="hidden sm:inline text-[#737373] tabular-nums pl-1">
                  {results.length} {results.length === 1 ? "result" : "results"}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="mt-6 overflow-y-auto flex-1 pb-12 no-scrollbar">
          {error && (
            <div className="p-4 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/30 text-[#F5C2BA] text-sm">
              {error}
            </div>
          )}

          {loading ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
              {Array.from({ length: 12 }).map((_, idx) => (
                <div key={idx} className="space-y-2 animate-pulse">
                  <div className="aspect-[2/3] rounded-lg bg-[#141414] border border-[var(--ff-border)]" />
                  <div className="h-3.5 w-3/4 rounded bg-[#FFFFFF]/[0.06]" />
                </div>
              ))}
            </div>
          ) : results.length > 0 ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-x-3.5 gap-y-6 sm:gap-x-4">
              {results.map((item) => (
                <MediaCard
                  key={`${item.mediaType}-${item.id}`}
                  item={item}
                  fullWidth
                />
              ))}
            </div>
          ) : hasActiveQuery ? (
            <div className="py-24 text-center space-y-2">
              <p className="text-[#FFFFFF] font-medium">No matches found</p>
              <p className="text-sm text-[#737373]">
                Try a different title, clear a filter, or browse genres below.
              </p>
            </div>
          ) : (
            <div className="space-y-8">
              {quickGenres.length > 0 && (
                <div className="space-y-3">
                  <p className="text-[11px] font-medium uppercase tracking-[0.12em] text-[#737373]">
                    Browse by genre
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {quickGenres.map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => setGenreFilter(g.id)}
                        className="group flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#141414] hover:bg-[#1F1F1F] border border-[var(--ff-border)] hover:border-[var(--ff-border-strong)] text-xs font-medium text-[#D4D4D4] hover:text-[#FFFFFF] transition-colors cursor-pointer"
                      >
                        <span>{g.name}</span>
                        <ArrowUpRight className="w-3 h-3 text-[#737373] group-hover:text-[var(--ff-accent)] transition-colors" />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {trendingSuggestions.length > 0 && (
                <div className="space-y-3">
                  <p className="text-[11px] font-medium uppercase tracking-[0.12em] text-[#737373]">
                    Popular right now
                  </p>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-x-3.5 gap-y-6 sm:gap-x-4">
                    {trendingSuggestions.map((item) => (
                      <MediaCard
                        key={`${item.mediaType}-${item.id}`}
                        item={item}
                        fullWidth
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
