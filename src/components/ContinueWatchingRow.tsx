import { Info, Play, X } from "lucide-react";
import { isTouchPhoneViewport } from "../lib/androidBridge";
import { tmdbImageUrl } from "../lib/tauri";
import { useAppStore } from "../store/useAppStore";

export function ContinueWatchingRow() {
  const {
    continueWatching,
    removeContinueWatching,
    startPlayback,
    openDetails,
  } = useAppStore();
  const isTouchUi = isTouchPhoneViewport();

  if (continueWatching.length === 0) return null;

  return (
    <section className="relative space-y-3">
      <div className="max-w-[1680px] mx-auto px-4 md:px-10">
        <h2 className="text-base sm:text-lg md:text-xl font-bold tracking-tight text-white">
          Continue Watching
        </h2>
      </div>

      <div
        className="flex gap-3 sm:gap-4 overflow-x-auto scroll-smooth px-4 md:px-10 py-2 no-scrollbar"
        style={{ scrollbarWidth: "none" }}
      >
        {continueWatching.map((entry) => {
          const thumb =
            tmdbImageUrl(entry.backdropPath, "w780") ||
            tmdbImageUrl(entry.posterPath, "w500");
          const pct =
            entry.durationSecs > 0
              ? Math.min(100, Math.round((entry.positionSecs / entry.durationSecs) * 100))
              : 0;
          const remainingMins =
            entry.durationSecs > entry.positionSecs
              ? Math.max(1, Math.round((entry.durationSecs - entry.positionSecs) / 60))
              : null;

          return (
            <div
              key={`${entry.mediaType}-${entry.tmdbId}-${entry.season}-${entry.episode}`}
              onClick={() =>
                startPlayback({
                  tmdbId: entry.tmdbId,
                  mediaType: entry.mediaType,
                  title: entry.title || `Title #${entry.tmdbId}`,
                  season: entry.season,
                  episode: entry.episode,
                  episodeTitle: entry.episodeTitle,
                  posterPath: entry.posterPath,
                  backdropPath: entry.backdropPath,
                  resumePositionSecs: entry.positionSecs,
                })
              }
              className="group relative flex-shrink-0 w-[260px] sm:w-[300px] aspect-video rounded-xl overflow-hidden bg-[#14141A] border border-white/8 cursor-pointer transition-all duration-300 hover:scale-[1.03] hover:border-white/25 hover:shadow-2xl"
            >
              {thumb ? (
                <img
                  src={thumb}
                  alt={entry.title || "Continue Watching"}
                  className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                />
              ) : (
                <div className="w-full h-full bg-zinc-900" />
              )}

              <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/35 to-black/20" />

              {/* Open expanded details / episodes view */}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  openDetails(entry.tmdbId, entry.mediaType);
                }}
                title={
                  entry.mediaType === "tv"
                    ? "Show Details & Episodes"
                    : "More Info"
                }
                aria-label="More Info"
                className="absolute top-2.5 right-11 w-7 h-7 rounded-full bg-black/75 hover:bg-white text-zinc-100 hover:text-black border border-white/20 flex items-center justify-center opacity-85 group-hover:opacity-100 transition-all duration-200 cursor-pointer shadow-lg"
              >
                <Info className="w-3.5 h-3.5" />
              </button>

              {/* Remove from row */}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  removeContinueWatching(entry.tmdbId, entry.mediaType);
                }}
                title="Remove from Continue Watching"
                className={`absolute top-2.5 right-2.5 p-1.5 rounded-full bg-black/75 hover:bg-red-600 text-zinc-200 hover:text-white transition-all duration-200 cursor-pointer ${
                  isTouchUi ? "opacity-90" : "opacity-85 md:opacity-0 md:group-hover:opacity-100"
                }`}
              >
                <X className="w-3.5 h-3.5" />
              </button>

              {/* Center resume play icon */}
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                <div className="w-11 h-11 rounded-full bg-white/20 backdrop-blur-md border border-white/30 flex items-center justify-center group-hover:bg-red-600 group-hover:border-red-500 group-hover:scale-110 transition-all duration-200">
                  <Play className="w-5 h-5 text-white fill-white ml-0.5" />
                </div>
              </div>

              <div className="absolute bottom-3 left-3 right-3 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      openDetails(entry.tmdbId, entry.mediaType);
                    }}
                    className="text-sm font-bold text-white truncate hover:underline text-left"
                  >
                    {entry.title || `TMDB #${entry.tmdbId}`}
                  </button>
                  {remainingMins !== null && (
                    <span className="text-[11px] text-zinc-300 shrink-0">
                      {remainingMins}m left
                    </span>
                  )}
                </div>
                {entry.mediaType === "tv" && (
                  <p className="text-xs text-zinc-300 truncate">
                    S{entry.season} E{entry.episode}
                    {entry.episodeTitle ? ` • ${entry.episodeTitle}` : ""}
                  </p>
                )}
              </div>

              {/* Progress bar */}
              <div className="absolute bottom-0 inset-x-0 h-1 bg-white/20">
                <div
                  className="h-full bg-red-600 transition-all"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
