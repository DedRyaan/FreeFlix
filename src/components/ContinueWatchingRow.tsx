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
        <h2 className="text-[15px] sm:text-base md:text-lg font-semibold tracking-[-0.015em] text-[#FFFFFF]">
          Continue Watching
        </h2>
      </div>

      <div
        className="flex gap-3.5 sm:gap-4 overflow-x-auto scroll-smooth px-4 md:px-10 py-1 no-scrollbar"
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
              className="group flex-shrink-0 w-[248px] sm:w-[292px] flex flex-col gap-2 cursor-pointer select-none"
            >
              {/* Thumbnail */}
              <div className="relative aspect-video w-full rounded-lg overflow-hidden bg-[#141414] border border-[var(--ff-border)] group-hover:border-[var(--ff-border-strong)] transition-colors">
                {thumb ? (
                  <img
                    src={thumb}
                    alt={entry.title || "Continue Watching"}
                    className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                  />
                ) : (
                  <div className="w-full h-full bg-[#141414]" />
                )}

                <div className="absolute inset-0 bg-gradient-to-t from-[#0B0B0B]/55 via-transparent to-[#0B0B0B]/35" />

                {/* Non-overlapping top-right corner actions */}
                <div className="absolute top-2 right-2 flex items-center gap-1.5 z-10">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      openDetails(entry.tmdbId, entry.mediaType);
                    }}
                    title={
                      entry.mediaType === "tv"
                        ? "Details & Episodes"
                        : "Details"
                    }
                    aria-label="Details"
                    className={`w-7 h-7 rounded-md bg-[#0B0B0B]/75 hover:bg-[#FFFFFF] text-[#FFFFFF] hover:text-[#0B0B0B] border border-[var(--ff-border-strong)] flex items-center justify-center transition-colors cursor-pointer ${
                      isTouchUi ? "opacity-90" : "opacity-0 group-hover:opacity-100"
                    }`}
                  >
                    <Info className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      removeContinueWatching(entry.tmdbId, entry.mediaType);
                    }}
                    title="Remove"
                    aria-label="Remove"
                    className={`w-7 h-7 rounded-md bg-[#0B0B0B]/75 hover:bg-[#EF4444] text-[#FFFFFF] border border-[var(--ff-border-strong)] flex items-center justify-center transition-colors cursor-pointer ${
                      isTouchUi ? "opacity-90" : "opacity-0 group-hover:opacity-100"
                    }`}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Hover play indicator */}
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="w-10 h-10 rounded-full bg-[#0B0B0B]/65 backdrop-blur-sm border border-[#FFFFFF]/30 flex items-center justify-center opacity-0 group-hover:opacity-100 group-hover:bg-[var(--ff-accent)] group-hover:border-[var(--ff-accent)] transition-all duration-200">
                    <Play className="w-4 h-4 text-[#FFFFFF] fill-[#FFFFFF] ml-0.5" />
                  </div>
                </div>

                {/* Crisp copper progress bar */}
                <div className="absolute bottom-0 inset-x-0 h-[3px] bg-[#FFFFFF]/20">
                  <div
                    className="h-full bg-[var(--ff-accent)] transition-all"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>

              {/* Clean metadata row below thumbnail (no text over faces) */}
              <div className="min-w-0 px-0.5 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      openDetails(entry.tmdbId, entry.mediaType);
                    }}
                    className="text-[13px] font-medium text-[#FFFFFF] truncate hover:text-[var(--ff-accent)] transition-colors text-left cursor-pointer"
                  >
                    {entry.title || `Title #${entry.tmdbId}`}
                  </button>
                  {remainingMins !== null && (
                    <span className="text-[11px] text-[#737373] tabular-nums shrink-0">
                      {remainingMins}m left
                    </span>
                  )}
                </div>
                {entry.mediaType === "tv" && (
                  <p className="text-[11px] text-[#A3A3A3] truncate tabular-nums">
                    S{entry.season} E{entry.episode}
                    {entry.episodeTitle ? ` · ${entry.episodeTitle}` : ""}
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
