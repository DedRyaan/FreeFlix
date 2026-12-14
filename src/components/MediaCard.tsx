import { Check, Play, Plus, Star } from "lucide-react";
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
      className={`group relative ${
        fullWidth
          ? "w-full"
          : "flex-shrink-0 w-[138px] sm:w-[185px] md:w-[200px]"
      } aspect-[2/3] rounded-xl overflow-hidden bg-[#14141A] border border-white/6 cursor-pointer transition-all duration-300 ease-out md:hover:scale-[1.06] hover:z-20 hover:border-white/25 hover:shadow-2xl hover:shadow-black/80`}
    >
      {poster ? (
        <img
          src={poster}
          alt={item.title}
          loading="lazy"
          className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
        />
      ) : (
        <div className="w-full h-full flex items-center justify-center p-4 text-center text-xs text-zinc-500 bg-zinc-900">
          {item.title}
        </div>
      )}

      {/* Top badges */}
      <div className="absolute top-2 left-2 right-2 flex items-center justify-between pointer-events-none">
        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-black/65 backdrop-blur-md text-zinc-200 border border-white/10">
          {item.mediaType === "tv" ? "TV" : "Movie"}
        </span>
        {item.voteAverage > 0 && (
          <span className="flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-black/65 backdrop-blur-md text-amber-400 border border-white/10">
            <Star className="w-2.5 h-2.5 fill-amber-400" />
            {item.voteAverage.toFixed(1)}
          </span>
        )}
      </div>

      {/* Title caption on touch devices (portrait & landscape) */}
      <div
        className={`${
          isTouchUi ? "flex" : "flex md:hidden"
        } absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/70 to-transparent p-2.5 pt-8 pointer-events-none flex-col justify-end`}
      >
        <h3 className="text-xs font-bold text-white line-clamp-1 leading-snug">
          {item.title}
        </h3>
      </div>

      {/* Desktop Hover overlay */}
      {!isTouchUi && (
        <div className="hidden md:flex absolute inset-0 bg-gradient-to-t from-black via-black/55 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-250 flex-col justify-end p-3">
        <h3 className="text-sm font-bold text-white line-clamp-2 leading-snug mb-1">
          {item.title}
        </h3>
        {year && <p className="text-[11px] text-zinc-400 mb-2.5">{year}</p>}
        <div className="flex items-center gap-2">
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
            className="flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md bg-white text-black font-bold text-xs hover:bg-zinc-200 transition-colors"
          >
            <Play className="w-3.5 h-3.5 fill-black" />
            Play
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
            className="p-1.5 rounded-md bg-white/15 hover:bg-white/25 text-white border border-white/15 transition-colors"
          >
            {inList ? (
              <Check className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <Plus className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </div>
      )}
    </div>
  );
}
