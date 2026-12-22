import { Info, Play, RotateCcw, Sparkles, Star } from "lucide-react";
import { tmdbImageUrl } from "../lib/tauri";
import type { MediaItem } from "../types/media";

interface PostPlayOverlayProps {
  title: string;
  mediaType: "movie" | "tv";
  suggestions: MediaItem[];
  onPlaySuggested: (item: MediaItem) => void;
  onOpenDetails: (item: MediaItem) => void;
  onReplay: () => void;
  onExit: () => void;
}

export function PostPlayOverlay({
  title,
  mediaType,
  suggestions,
  onPlaySuggested,
  onOpenDetails,
  onReplay,
  onExit,
}: PostPlayOverlayProps) {
  return (
    <div className="absolute inset-0 z-30 bg-black/90 backdrop-blur-md overflow-y-auto p-4 sm:p-8 flex flex-col justify-center">
      <div className="max-w-4xl w-full mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-red-400">
              <Sparkles className="w-4 h-4" />
              <span>
                {mediaType === "tv" ? "Series Episode Complete" : "Movie Complete"}
              </span>
            </div>
            <h2 className="text-xl sm:text-3xl font-black text-white">
              Because You Watched {title}
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={onReplay}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white/12 hover:bg-white/20 text-white text-xs font-semibold cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Replay</span>
            </button>
            <button
              onClick={onExit}
              className="px-4 py-2 rounded-lg bg-[#FFFFFF] text-[#0B0B0B] hover:bg-[#E5E5E5] text-xs font-semibold cursor-pointer"
            >
              Back to Browse
            </button>
          </div>
        </div>

        {suggestions.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
            {suggestions.slice(0, 6).map((item) => {
              const thumb =
                tmdbImageUrl(item.backdropPath, "w780") ||
                tmdbImageUrl(item.posterPath, "w500");
              return (
                <div
                  key={`${item.mediaType}-${item.id}`}
                  onClick={() => onPlaySuggested(item)}
                  className="group rounded-xl overflow-hidden bg-[#141414] border border-[var(--ff-border-strong)] hover:border-white/30 cursor-pointer transition-all"
                >
                  <div className="relative aspect-video bg-[#1F1F1F]">
                    {thumb && (
                      <img
                        src={thumb}
                        alt={item.title}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                      />
                    )}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/30 to-transparent flex items-center justify-center">
                      <div className="w-10 h-10 rounded-full bg-[#E50914]/90 group-hover:scale-110 transition-transform flex items-center justify-center shadow-xl">
                        <Play className="w-4 h-4 text-white fill-white ml-0.5" />
                      </div>
                    </div>
                  </div>
                  <div className="p-3 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-bold text-white truncate">
                        {item.title}
                      </h3>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenDetails(item);
                        }}
                        title="More Info"
                        className="p-1.5 rounded-full bg-white/8 hover:bg-white/20 text-[#D4D4D4] shrink-0 cursor-pointer"
                      >
                        <Info className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-[#A3A3A3]">
                      <span className="uppercase font-semibold">
                        {item.mediaType === "tv" ? "Series" : "Movie"}
                      </span>
                      {item.releaseDate && (
                        <span>{item.releaseDate.slice(0, 4)}</span>
                      )}
                      {item.voteAverage > 0 && (
                        <span className="flex items-center gap-0.5 text-amber-400">
                          <Star className="w-3 h-3 fill-amber-400" />
                          {item.voteAverage.toFixed(1)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="p-6 rounded-xl bg-[#141414] border border-[var(--ff-border)] text-center text-sm text-[#A3A3A3]">
            Finished watching. Return to browse to pick your next title.
          </div>
        )}
      </div>
    </div>
  );
}
