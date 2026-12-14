import { Check, Info, Play, Plus, Star } from "lucide-react";
import { tmdbImageUrl } from "../lib/tauri";
import { useAppStore } from "../store/useAppStore";
import type { MediaDetails } from "../types/media";

interface HeroBillboardProps {
  media: MediaDetails;
}

export function HeroBillboard({ media }: HeroBillboardProps) {
  const { openDetails, isWatchlisted, toggleWatchlist, startPlayback } =
    useAppStore();
  const inList = isWatchlisted(media.id, media.mediaType);
  const backdrop = tmdbImageUrl(media.backdropPath, "original");
  const year = media.releaseDate?.slice(0, 4);

  const handlePlay = () => {
    startPlayback({
      tmdbId: media.id,
      mediaType: media.mediaType,
      title: media.title,
      season: media.mediaType === "tv" ? 1 : 0,
      episode: media.mediaType === "tv" ? 1 : 0,
      posterPath: media.posterPath,
      backdropPath: media.backdropPath,
    });
  };

  return (
    <section className="relative w-full h-[56vh] min-h-[380px] sm:h-[78vh] sm:min-h-[540px] max-h-[820px] overflow-hidden select-none">
      {backdrop ? (
        <img
          src={backdrop}
          alt={media.title}
          className="absolute inset-0 w-full h-full object-cover object-center scale-[1.02] transition-transform duration-700"
        />
      ) : (
        <div className="absolute inset-0 bg-gradient-to-br from-zinc-900 to-[#0B0B0F]" />
      )}

      {/* Cinematic gradients */}
      <div className="absolute inset-0 bg-gradient-to-r from-[#0B0B0F] via-[#0B0B0F]/70 to-transparent" />
      <div className="absolute inset-0 bg-gradient-to-t from-[#0B0B0F] via-[#0B0B0F]/30 to-transparent" />
      <div className="absolute inset-0 bg-gradient-to-b from-[#0B0B0F]/60 via-transparent to-transparent" />

      <div className="relative z-10 h-full max-w-[1680px] mx-auto px-4 md:px-10 flex flex-col justify-end pb-10 sm:pb-16 md:pb-20">
        <div className="max-w-2xl space-y-3 sm:space-y-4">
          <div className="flex flex-wrap items-center gap-2.5 text-xs font-semibold uppercase tracking-wider">
            <span className="px-2.5 py-1 rounded bg-red-600/90 text-white shadow">
              {media.mediaType === "tv" ? "Trending Series" : "Trending Film"}
            </span>
            {media.voteAverage > 0 && (
              <span className="flex items-center gap-1 px-2.5 py-1 rounded bg-black/50 backdrop-blur-md border border-white/10 text-amber-400">
                <Star className="w-3.5 h-3.5 fill-amber-400" />
                {media.voteAverage.toFixed(1)}
              </span>
            )}
            {year && (
              <span className="px-2.5 py-1 rounded bg-black/50 backdrop-blur-md border border-white/10 text-zinc-200">
                {year}
              </span>
            )}
            {media.runtime && (
              <span className="px-2.5 py-1 rounded bg-black/50 backdrop-blur-md border border-white/10 text-zinc-200">
                {media.runtime} min
              </span>
            )}
            {media.numberOfSeasons && (
              <span className="px-2.5 py-1 rounded bg-black/50 backdrop-blur-md border border-white/10 text-zinc-200">
                {media.numberOfSeasons}{" "}
                {media.numberOfSeasons === 1 ? "Season" : "Seasons"}
              </span>
            )}
          </div>

          <h1 className="text-3xl sm:text-5xl md:text-6xl font-black tracking-tight text-white drop-shadow-2xl leading-[1.06]">
            {media.title}
          </h1>

          {media.genres.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-300">
              {media.genres.slice(0, 4).map((g) => (
                <span
                  key={g.id}
                  className="px-2.5 py-0.5 rounded-full bg-white/10 backdrop-blur-sm border border-white/10"
                >
                  {g.name}
                </span>
              ))}
            </div>
          )}

          <p className="text-sm sm:text-base text-zinc-300 line-clamp-3 leading-relaxed max-w-xl">
            {media.overview}
          </p>

          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 pt-1 sm:pt-2">
            <button
              onClick={handlePlay}
              className="flex items-center gap-2 px-5 py-2.5 sm:px-7 sm:py-3 rounded-lg bg-white text-black font-bold text-sm hover:bg-zinc-200 active:scale-[0.98] transition-all shadow-xl cursor-pointer"
            >
              <Play className="w-5 h-5 fill-black" />
              <span>Play</span>
            </button>

            <button
              onClick={() =>
                toggleWatchlist({
                  tmdbId: media.id,
                  mediaType: media.mediaType,
                  title: media.title,
                  posterPath: media.posterPath,
                  backdropPath: media.backdropPath,
                  voteAverage: media.voteAverage,
                  releaseDate: media.releaseDate,
                })
              }
              className="flex items-center gap-2 px-5 py-3 rounded-lg bg-white/12 hover:bg-white/20 backdrop-blur-md border border-white/15 text-white font-semibold text-sm active:scale-[0.98] transition-all cursor-pointer"
            >
              {inList ? (
                <>
                  <Check className="w-4 h-4 text-emerald-400" />
                  <span>In My List</span>
                </>
              ) : (
                <>
                  <Plus className="w-4 h-4" />
                  <span>My List</span>
                </>
              )}
            </button>

            <button
              onClick={() => openDetails(media.id, media.mediaType)}
              className="flex items-center gap-2 px-5 py-3 rounded-lg bg-zinc-900/75 hover:bg-zinc-800/90 backdrop-blur-md border border-white/10 text-zinc-200 font-semibold text-sm active:scale-[0.98] transition-all cursor-pointer"
            >
              <Info className="w-4 h-4" />
              <span>More Info</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
