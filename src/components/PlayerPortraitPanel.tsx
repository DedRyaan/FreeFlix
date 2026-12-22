import {
  BookmarkCheck,
  BookmarkPlus,
  ChevronLeft,
  ChevronRight,
  FastForward,
  Loader2,
  Maximize2,
  Play,
  Sparkles,
  Star,
} from "lucide-react";
import { tmdbImageUrl } from "../lib/tauri";
import type {
  EpisodeInfo,
  MediaDetails,
  MediaItem,
  SeasonSummary,
  WatchProgress,
} from "../types/media";
import type { PlayerSession } from "../store/useAppStore";

interface PlayerPortraitPanelProps {
  playerSession: PlayerSession;
  mediaDetails: MediaDetails | null;
  seasonsList: SeasonSummary[];
  drawerSeason: number;
  setDrawerSeason: (s: number) => void;
  drawerEpisodes: EpisodeInfo[];
  loadingEpisodes: boolean;
  showProgressMap: Record<string, WatchProgress>;
  suggestedWatches: MediaItem[];
  inWatchlist: boolean;
  autoSkipIntro: boolean;
  onToggleWatchlist: () => void;
  onToggleAutoSkip: () => void;
  onEnterLandscape: () => void;
  onSelectEpisode: (ep: EpisodeInfo, nextEpObj?: EpisodeInfo) => void;
  onPlaySuggested: (item: MediaItem) => void;
  onOpenDetails: (item: MediaItem) => void;
}

export function PlayerPortraitPanel({
  playerSession,
  mediaDetails,
  seasonsList,
  drawerSeason,
  setDrawerSeason,
  drawerEpisodes,
  loadingEpisodes,
  showProgressMap,
  suggestedWatches,
  inWatchlist,
  autoSkipIntro,
  onToggleWatchlist,
  onToggleAutoSkip,
  onEnterLandscape,
  onSelectEpisode,
  onPlaySuggested,
  onOpenDetails,
}: PlayerPortraitPanelProps) {
  const currentIdx = drawerEpisodes.findIndex(
    (e) =>
      drawerSeason === playerSession.season &&
      e.episodeNumber === playerSession.episode
  );
  const currentEpisode = currentIdx >= 0 ? drawerEpisodes[currentIdx] : undefined;
  const prevEpisode = currentIdx > 0 ? drawerEpisodes[currentIdx - 1] : undefined;
  const nextEpisode =
    currentIdx >= 0 && currentIdx + 1 < drawerEpisodes.length
      ? drawerEpisodes[currentIdx + 1]
      : undefined;

  const year = mediaDetails?.releaseDate?.slice(0, 4);

  return (
    <div className="flex-1 overflow-y-auto bg-[#0B0B0B] px-4 py-4 space-y-5 pb-10">
      {/* Title & Metadata */}
      <div className="space-y-2.5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-lg font-extrabold text-white leading-tight">
              {playerSession.title}
            </h1>
            <div className="flex flex-wrap items-center gap-2 mt-1 text-xs text-[#A3A3A3]">
              {year && <span>{year}</span>}
              {mediaDetails && mediaDetails.voteAverage > 0 && (
                <span className="flex items-center gap-1 text-amber-400 font-semibold">
                  <Star className="w-3 h-3 fill-amber-400" />
                  {mediaDetails.voteAverage.toFixed(1)}
                </span>
              )}
              {mediaDetails?.runtime && playerSession.mediaType === "movie" && (
                <span>{mediaDetails.runtime}m</span>
              )}
              {mediaDetails?.genres?.slice(0, 3).map((g) => (
                <span
                  key={g.id}
                  className="px-2 py-0.5 rounded-full bg-white/8 text-[11px] text-[#D4D4D4]"
                >
                  {g.name}
                </span>
              ))}
            </div>
          </div>

          <button
            onClick={onEnterLandscape}
            className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#FFFFFF] hover:bg-[#E5E5E5] text-[#0B0B0B] text-xs font-bold cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            <span>Landscape</span>
          </button>
        </div>

        {/* Quick Actions Row */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={onToggleWatchlist}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/8 border border-[var(--ff-border)] text-xs font-semibold text-[#F0F0F0] cursor-pointer"
          >
            {inWatchlist ? (
              <>
                <BookmarkCheck className="w-3.5 h-3.5 text-[#46D369]" />
                <span>In My List</span>
              </>
            ) : (
              <>
                <BookmarkPlus className="w-3.5 h-3.5" />
                <span>My List</span>
              </>
            )}
          </button>

          {playerSession.mediaType === "tv" && (
            <>
              <button
                onClick={onToggleAutoSkip}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer ${
                  autoSkipIntro
                    ? "bg-[#E50914]/18 border-[#E50914]/45 text-[#FCA5A5]"
                    : "bg-white/8 border-[var(--ff-border)] text-[#D4D4D4]"
                }`}
              >
                <FastForward className="w-3.5 h-3.5" />
                <span>Auto Skip: {autoSkipIntro ? "ON" : "OFF"}</span>
              </button>

              {prevEpisode && (
                <button
                  onClick={() => onSelectEpisode(prevEpisode, currentEpisode)}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/8 border border-[var(--ff-border)] text-xs font-semibold text-[#F0F0F0] cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Prev Ep</span>
                </button>
              )}

              {nextEpisode && (
                <button
                  onClick={() =>
                    onSelectEpisode(
                      nextEpisode,
                      drawerEpisodes[currentIdx + 2]
                    )
                  }
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white text-black text-xs font-bold cursor-pointer"
                >
                  <span>Next Ep</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Currently Playing Episode Info (Series) or Synopsis (Movie) */}
      {playerSession.mediaType === "tv" ? (
        <div className="p-3.5 rounded-xl bg-[#141414] border border-[var(--ff-border)] space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-red-400">
              Now Playing • S{playerSession.season} E{playerSession.episode}
            </span>
            <div className="flex items-center gap-2 text-[11px] text-[#A3A3A3]">
              {currentEpisode?.airDate && <span>{currentEpisode.airDate}</span>}
              {currentEpisode?.runtime && <span>{currentEpisode.runtime}m</span>}
            </div>
          </div>
          <h2 className="text-sm font-bold text-white">
            {currentEpisode?.name ||
              playerSession.episodeTitle ||
              `Episode ${playerSession.episode}`}
          </h2>
          {(currentEpisode?.overview || mediaDetails?.overview) && (
            <p className="text-xs text-[#D4D4D4] leading-relaxed">
              {currentEpisode?.overview || mediaDetails?.overview}
            </p>
          )}
        </div>
      ) : (
        mediaDetails?.overview && (
          <div className="p-3.5 rounded-xl bg-[#141414] border border-[var(--ff-border)] space-y-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#A3A3A3]">
              Synopsis
            </span>
            <p className="text-xs text-[#D4D4D4] leading-relaxed">
              {mediaDetails.overview}
            </p>
          </div>
        )
      )}

      {/* Season & Episode List (TV Series) */}
      {playerSession.mediaType === "tv" && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-white">Episodes</h3>
            {seasonsList.length > 0 && (
              <select
                value={drawerSeason}
                onChange={(e) => setDrawerSeason(Number(e.target.value))}
                className="bg-[#141414] border border-[var(--ff-border-strong)] rounded-lg px-2.5 py-1.5 text-xs font-semibold text-white outline-none"
              >
                {seasonsList.map((s) => (
                  <option
                    key={s.seasonNumber}
                    value={s.seasonNumber}
                    className="bg-[#141414]"
                  >
                    {s.name || `Season ${s.seasonNumber}`}
                  </option>
                ))}
              </select>
            )}
          </div>

          {loadingEpisodes ? (
            <div className="py-6 flex items-center justify-center gap-2 text-xs text-[#A3A3A3]">
              <Loader2 className="w-4 h-4 animate-spin text-[#E50914]" />
              <span>Loading episodes...</span>
            </div>
          ) : (
            <div className="space-y-2">
              {drawerEpisodes.map((ep, idx) => {
                const isCurrent =
                  drawerSeason === playerSession.season &&
                  ep.episodeNumber === playerSession.episode;
                const prog =
                  showProgressMap[`${ep.seasonNumber}-${ep.episodeNumber}`];
                const pct =
                  prog && prog.durationSecs > 0
                    ? Math.min(
                        100,
                        Math.round((prog.positionSecs / prog.durationSecs) * 100)
                      )
                    : 0;
                const still = tmdbImageUrl(ep.stillPath, "w342");

                return (
                  <button
                    key={ep.id}
                    onClick={() =>
                      onSelectEpisode(ep, drawerEpisodes[idx + 1])
                    }
                    className={`w-full text-left flex gap-3 p-2.5 rounded-xl border transition-colors cursor-pointer ${
                      isCurrent
                        ? "bg-[#E50914]/18 border-[#E50914]/55"
                        : "bg-[#141414] hover:bg-white/8 border-[var(--ff-border)]"
                    }`}
                  >
                    <div className="relative w-28 aspect-video rounded-lg overflow-hidden bg-[#1F1F1F] shrink-0">
                      {still ? (
                        <img
                          src={still}
                          alt={ep.name}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-[10px] text-[#737373]">
                          S{ep.seasonNumber}E{ep.episodeNumber}
                        </div>
                      )}
                      {pct > 0 && (
                        <div className="absolute bottom-0 inset-x-0 h-1 bg-white/20">
                          <div
                            className="h-full bg-[#E50914]"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-white truncate">
                          {ep.episodeNumber}. {ep.name}
                        </span>
                        {ep.runtime && (
                          <span className="text-[10px] text-[#A3A3A3] shrink-0">
                            {ep.runtime}m
                          </span>
                        )}
                      </div>
                      {ep.overview && (
                        <p className="text-[11px] text-[#A3A3A3] line-clamp-2 leading-snug">
                          {ep.overview}
                        </p>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Suggested Watches */}
      {suggestedWatches.length > 0 && (
        <div className="space-y-3 pt-1">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#E50914]" />
            <h3 className="text-sm font-bold text-white">
              Suggested Watches
            </h3>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {suggestedWatches.slice(0, 6).map((item) => {
              const img =
                tmdbImageUrl(item.backdropPath, "w780") ||
                tmdbImageUrl(item.posterPath, "w342");
              return (
                <div
                  key={`${item.mediaType}-${item.id}`}
                  onClick={() => onPlaySuggested(item)}
                  className="rounded-xl overflow-hidden bg-[#141414] border border-[var(--ff-border)] cursor-pointer active:scale-[0.98] transition-transform"
                >
                  <div className="relative aspect-video bg-[#1F1F1F]">
                    {img && (
                      <img
                        src={img}
                        alt={item.title}
                        className="w-full h-full object-cover"
                      />
                    )}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/20 to-transparent flex items-end justify-between p-2">
                      <span className="px-1.5 py-0.5 rounded bg-black/70 text-[9px] font-bold uppercase text-[#F0F0F0]">
                        {item.mediaType === "tv" ? "Series" : "Movie"}
                      </span>
                      <span className="w-7 h-7 rounded-full bg-white text-black flex items-center justify-center shadow">
                        <Play className="w-3.5 h-3.5 fill-black ml-0.5" />
                      </span>
                    </div>
                  </div>
                  <div className="p-2 flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-white truncate">
                      {item.title}
                    </span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenDetails(item);
                      }}
                      className="text-[10px] font-semibold text-[#A3A3A3] hover:text-white shrink-0 px-1.5 py-0.5 rounded bg-white/8"
                    >
                      Info
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
