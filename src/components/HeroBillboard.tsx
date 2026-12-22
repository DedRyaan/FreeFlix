import { Check, Info, Play, Plus } from "lucide-react";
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

  const metaParts: string[] = [
    media.mediaType === "tv" ? "Series" : "Film",
  ];
  if (year) metaParts.push(year);
  if (media.voteAverage > 0) metaParts.push(`★ ${media.voteAverage.toFixed(1)}`);
  if (media.runtime) metaParts.push(`${media.runtime}m`);
  if (media.numberOfSeasons) {
    metaParts.push(
      `${media.numberOfSeasons} ${media.numberOfSeasons === 1 ? "Season" : "Seasons"}`
    );
  }

  return (
    <section className="relative w-full min-h-[460px] h-[64vh] sm:h-[76vh] sm:min-h-[540px] max-h-[820px] overflow-hidden select-none">
      {backdrop ? (
        <img
          src={backdrop}
          alt={media.title}
          className="absolute inset-0 w-full h-full object-cover object-top sm:object-center"
        />
      ) : (
        <div className="absolute inset-0 bg-[#141414]" />
      )}

      {/* Calm editorial gradients */}
      <div className="absolute inset-0 bg-gradient-to-r from-[#0B0B0B] via-[#0B0B0B]/68 to-transparent" />
      <div className="absolute inset-0 bg-gradient-to-t from-[#0B0B0B] via-[#0B0B0B]/32 to-[#0B0B0B]/45" />

      <div className="relative z-10 h-full max-w-[1680px] mx-auto px-4 md:px-10 pt-20 sm:pt-28 flex flex-col justify-end pb-8 sm:pb-14 md:pb-16">
        <div className="max-w-2xl space-y-3 sm:space-y-4">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] sm:text-xs font-medium uppercase tracking-[0.12em] text-[#D4D4D4] tabular-nums">
            <span className="text-[var(--ff-accent)] font-semibold">
              {metaParts[0]}
            </span>
            {metaParts.slice(1).map((part, i) => (
              <span key={i} className="flex items-center gap-2.5">
                <span className="text-[#737373]">·</span>
                <span>{part}</span>
              </span>
            ))}
          </div>

          <h1 className="text-3xl sm:text-5xl md:text-6xl font-bold tracking-[-0.03em] text-[#FFFFFF] leading-[1.04]">
            {media.title}
          </h1>

          {media.genres.length > 0 && (
            <p className="text-xs sm:text-[13px] text-[#A3A3A3] tracking-wide">
              {media.genres
                .slice(0, 4)
                .map((g) => g.name)
                .join("  ·  ")}
            </p>
          )}

          <p className="text-sm sm:text-[15px] text-[#D2CCC1]/90 line-clamp-2 sm:line-clamp-3 leading-relaxed max-w-xl">
            {media.overview}
          </p>

          <div className="flex flex-wrap items-center gap-2.5 pt-2">
            <button
              onClick={handlePlay}
              className="flex items-center gap-2 px-5 py-2.5 sm:px-6 sm:py-3 rounded-lg bg-[#FFFFFF] text-[#0B0B0B] font-semibold text-sm hover:bg-[#E5E5E5] active:scale-[0.98] transition-all cursor-pointer"
            >
              <Play className="w-4 h-4 fill-[#0B0B0B]" />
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
              className="flex items-center gap-2 px-4 py-2.5 sm:px-5 sm:py-3 rounded-lg bg-[#141414]/70 hover:bg-[#1F1F1F] backdrop-blur-md border border-[var(--ff-border-strong)] text-[#FFFFFF] font-medium text-sm active:scale-[0.98] transition-all cursor-pointer"
            >
              {inList ? (
                <>
                  <Check className="w-4 h-4 text-[#46D369]" />
                  <span>Saved</span>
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
              className="flex items-center gap-2 px-4 py-2.5 sm:px-5 sm:py-3 rounded-lg bg-transparent hover:bg-[#FFFFFF]/[0.08] border border-transparent hover:border-[var(--ff-border)] text-[#D4D4D4] hover:text-[#FFFFFF] font-medium text-sm active:scale-[0.98] transition-all cursor-pointer"
            >
              <Info className="w-4 h-4" />
              <span>Details</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
