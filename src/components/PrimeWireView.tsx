import { Database, Film, Play, Search, Server, Tv, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api } from "../lib/tauri";
import { useAppStore } from "../store/useAppStore";
import type { PrimeWireCatalog, PrimeWireDetails, PrimeWireItem } from "../types/media";

export function PrimeWireView() {
  const { startPlayback } = useAppStore();
  const [catalog, setCatalog] = useState<PrimeWireCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filterType, setFilterType] = useState<"all" | "movie" | "tv">("all");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<PrimeWireDetails | null>(null);
  const [loadingDetails, setLoadingDetails] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .primewireGetCatalog()
      .then((res) => {
        if (!cancelled) {
          setCatalog(res);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(
            typeof err === "object" && err !== null && "message" in err
              ? String((err as { message: unknown }).message)
              : String(err)
          );
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const items = useMemo(() => {
    if (!catalog) return [];
    const combined: PrimeWireItem[] =
      filterType === "movie"
        ? catalog.movies
        : filterType === "tv"
        ? catalog.tvShows
        : [...catalog.movies, ...catalog.tvShows];

    const q = search.trim().toLowerCase();
    if (!q) return combined;
    return combined.filter((i) => i.title.toLowerCase().includes(q));
  }, [catalog, filterType, search]);

  const openItem = async (item: PrimeWireItem) => {
    setLoadingDetails(true);
    try {
      const d = await api.primewireGetDetails(item.sId, item.mediaType);
      setSelected(d);
    } catch {
      setSelected({
        sId: item.sId,
        mediaType: item.mediaType,
        title: item.title,
        description: "",
        releaseDate: item.year,
        backdropUrl: null,
        posterUrl: item.posterUrl,
        servers: [],
        embedUrl: `https://primewire.mov/embed/${item.mediaType}?s_id=${item.sId}`,
      });
    } finally {
      setLoadingDetails(false);
    }
  };

  const playPrimeWireItem = async (d: PrimeWireDetails) => {
    setSelected(null);
    // Try matching TMDB ID by title so all fast providers (VidLink/VidSrc/VidFast) also resolve
    try {
      const searchRes = await api.tmdbSearch({
        query: d.title,
        mediaType: d.mediaType,
      });
      const match = searchRes.results[0];
      if (match) {
        await startPlayback({
          tmdbId: match.id,
          mediaType: d.mediaType,
          title: match.title,
          season: d.mediaType === "tv" ? 1 : 0,
          episode: d.mediaType === "tv" ? 1 : 0,
          posterPath: match.posterPath,
          backdropPath: match.backdropPath,
        });
        return;
      }
    } catch {
      // TMDB key not configured or offline -> fall back directly to PrimeWire embed
    }

    await startPlayback({
      tmdbId: d.sId,
      mediaType: d.mediaType,
      title: d.title,
      season: d.mediaType === "tv" ? 1 : 0,
      episode: d.mediaType === "tv" ? 1 : 0,
      posterPath: d.posterUrl,
      backdropPath: d.backdropUrl,
      directSources: [
        {
          url: d.embedUrl,
          proxiedUrl: d.embedUrl,
          quality: d.servers[0]?.quality || "1080p",
          isHls: false,
          sourceType: "embed",
          headers: {},
          subtitles: [],
          providerName: "PrimeWire",
          latencyMs: 0,
          score: 540,
        },
      ],
    });
  };

  return (
    <div className="max-w-[1680px] mx-auto px-4 md:px-10 pt-20 md:pt-24 pb-28 md:pb-16 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Database className="w-6 h-6 text-red-500" />
          <div>
            <h1 className="text-2xl md:text-3xl font-extrabold text-white">
              PrimeWire Catalog
            </h1>
            <p className="text-xs text-zinc-400">
              Live public catalog &amp; multi-host server index from primewire.mov (works with or without TMDB key)
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter PrimeWire catalog..."
              className="pl-9 pr-3 py-1.5 rounded-full bg-[#14141A] border border-white/12 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-red-500"
            />
          </div>
          {(["all", "movie", "tv"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setFilterType(t)}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer transition-colors ${
                filterType === t
                  ? "bg-red-600 text-white"
                  : "bg-white/8 text-zinc-300 hover:bg-white/15"
              }`}
            >
              {t === "movie" && <Film className="w-3.5 h-3.5" />}
              {t === "tv" && <Tv className="w-3.5 h-3.5" />}
              <span>{t === "all" ? "All" : t === "movie" ? "Movies" : "TV Shows"}</span>
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-950/40 border border-red-500/30 text-sm text-red-200">
          {error}
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-4">
          {Array.from({ length: 14 }).map((_, i) => (
            <div
              key={i}
              className="aspect-[2/3] rounded-xl bg-[#14141A] animate-pulse border border-white/5"
            />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-4">
          {items.map((item) => (
            <div
              key={`${item.mediaType}-${item.sId}`}
              onClick={() => openItem(item)}
              className="group relative aspect-[2/3] rounded-xl overflow-hidden bg-[#14141A] border border-white/6 cursor-pointer transition-all duration-300 hover:scale-[1.05] hover:border-white/25 hover:shadow-2xl"
            >
              {item.posterUrl ? (
                <img
                  src={item.posterUrl}
                  alt={item.title}
                  loading="lazy"
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center p-3 text-center text-xs text-zinc-500">
                  {item.title}
                </div>
              )}
              <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded text-[10px] font-bold uppercase bg-black/70 text-zinc-200 border border-white/10">
                {item.mediaType === "tv" ? "TV" : "Movie"}
              </span>
              <div className="absolute inset-0 bg-gradient-to-t from-black via-black/45 to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex flex-col justify-end p-3">
                <p className="text-sm font-bold text-white line-clamp-2">{item.title}</p>
                {item.year && <p className="text-[11px] text-zinc-400">{item.year}</p>}
              </div>
            </div>
          ))}
        </div>
      )}

      {(selected || loadingDetails) && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
          onClick={() => setSelected(null)}
        >
          <div
            className="w-full max-w-2xl bg-[#14141A] border border-white/12 rounded-2xl overflow-hidden shadow-2xl relative"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setSelected(null)}
              className="absolute top-4 right-4 z-10 p-2 rounded-full bg-black/70 text-white border border-white/15 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>

            {loadingDetails || !selected ? (
              <div className="p-10 text-center text-sm text-zinc-400">
                Loading PrimeWire metadata &amp; servers...
              </div>
            ) : (
              <div>
                {selected.backdropUrl && (
                  <div className="relative h-56 bg-black">
                    <img
                      src={selected.backdropUrl}
                      alt={selected.title}
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-[#14141A] to-transparent" />
                  </div>
                )}
                <div className="p-6 space-y-4">
                  <div>
                    <h2 className="text-2xl font-extrabold text-white">
                      {selected.title}
                    </h2>
                    {selected.releaseDate && (
                      <p className="text-xs text-zinc-400 mt-0.5">
                        {selected.releaseDate}
                      </p>
                    )}
                  </div>
                  {selected.description && (
                    <p className="text-sm text-zinc-300 leading-relaxed">
                      {selected.description}
                    </p>
                  )}

                  {selected.servers.length > 0 && (
                    <div className="space-y-2">
                      <p className="text-xs font-bold uppercase tracking-wider text-zinc-400">
                        Available PrimeWire Hosts ({selected.servers.length})
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {selected.servers.map((srv, idx) => (
                          <span
                            key={`${srv.name}-${idx}`}
                            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#0B0B0F] border border-white/10 text-xs text-zinc-200"
                          >
                            <Server className="w-3 h-3 text-emerald-400" />
                            <span>{srv.name}</span>
                            {srv.quality && (
                              <span className="px-1.5 py-0.5 rounded bg-red-600/25 text-red-200 text-[10px] font-bold">
                                {srv.quality}
                              </span>
                            )}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="pt-2">
                    <button
                      onClick={() => playPrimeWireItem(selected)}
                      className="flex items-center gap-2 px-6 py-2.5 rounded-lg bg-white text-black font-bold text-sm hover:bg-zinc-200 cursor-pointer"
                    >
                      <Play className="w-4 h-4 fill-black" />
                      <span>Play Now</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
