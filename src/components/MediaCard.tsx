import { Check, Play, Plus } from "lucide-react";
import { isTouchPhoneViewport } from "../lib/androidBridge";
import { tmdbImageUrl } from "../lib/tauri";
import { useAppStore } from "../store/useAppStore";
import type { MediaItem } from "../types/media";

interface MediaCardProps {
  item: MediaItem;
  fullWidth?: boolean;
}

export function MediaCard({ item, fullWidth = false }: MediaCardProps) {
  const { openDetails, isWatchlisted, toggleWatchlist, startPlayback } =
    useAppStore();
  const isTouchUi = isTouchPhoneViewport();
  const inList = isWatchlisted(item.id, item.mediaType);
  const poster = tmdbImageUrl(item.posterPath, "w342");
  const year = item.releaseDate?.slice(0, 4);

  return (
    <div
      onClick={() => openDetails(item.id, item.mediaType)}
      className={`group flex flex-col gap-2 cursor-pointer select-none ${
        fullWidth
          ? "w-full min-w-0"
          : "flex-shrink-0 w-[132px] sm:w-[168px] md:w-[186px]"
      }`}
    >
      {/* Clean unblemished artwork — zero resting badge clutter */}
      <div className="relative aspect-[2/3] w-full rounded-lg overflow-hidden bg-[#141414] border border-[var(--ff-border)] transition-all duration-300 ease-out group-hover:border-[var(--ff-border-strong)]">
        {poster ? (
          <img
            src={poster}
            alt={item.title}
            loading="lazy"
            className="w-full h-full object-cover transition-transform duration-500 ease-out md:group-hover:scale-[1.04]"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center p-4 text-center text-xs text-[#737373] bg-[#141414]">
            {item.title}
          </div>
        )}

        {/* Subtle desktop hover action tray */}
        {!isTouchUi && (
          <div className="hidden md:flex absolute inset-0 bg-gradient-to-t from-[#0B0B0B]/92 via-[#0B0B0B]/25 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-200 flex-col justify-end p-2.5">
            <div className="flex items-center gap-1.5">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  startPlayback({
                    tmdbId: item.id,
                    mediaType: item.mediaType,
                    title: item.title,
                    season: item.mediaType === "tv" ? 1 : 0,
                    episode: item.mediaType === "tv" ? 1 : 0,
                    posterPath: item.posterPath,
                    backdropPath: item.backdropPath,
                  });
                }}
                className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md bg-[#FFFFFF] text-[#0B0B0B] font-semibold text-xs hover:bg-[#E5E5E5] transition-colors cursor-pointer"
              >
                <Play className="w-3 h-3 fill-[#0B0B0B]" />
                <span>Play</span>
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  toggleWatchlist({
                    tmdbId: item.id,
                    mediaType: item.mediaType,
                    title: item.title,
                    posterPath: item.posterPath,
                    backdropPath: item.backdropPath,
                    voteAverage: item.voteAverage,
                    releaseDate: item.releaseDate,
                  });
                }}
                title={inList ? "Remove from My List" : "Add to My List"}
                className="p-1.5 rounded-md bg-[#1F1F1F]/90 hover:bg-[#2A2A2A] text-[#FFFFFF] border border-[var(--ff-border-strong)] transition-colors cursor-pointer"
              >
                {inList ? (
                  <Check className="w-3.5 h-3.5 text-[#46D369]" />
                ) : (
                  <Plus className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Crisp metadata strip neatly below poster */}
      <div className="min-w-0 px-0.5 space-y-0.5">
        <h3 className="text-[13px] font-medium text-[#FFFFFF] truncate leading-snug group-hover:text-[var(--ff-accent)] transition-colors">
          {item.title}
        </h3>
        <div className="flex items-center gap-1.5 text-[11px] text-[#737373] tabular-nums truncate">
          <span>{item.mediaType === "tv" ? "TV" : "Film"}</span>
          {year && (
            <>
              <span>·</span>
              <span>{year}</span>
            </>
          )}
          {item.voteAverage > 0 && (
            <>
              <span>·</span>
              <span className="text-[#A3A3A3]">★ {item.voteAverage.toFixed(1)}</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
