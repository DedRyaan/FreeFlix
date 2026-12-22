import {
  Check,
  CheckCircle2,
  Clock,
  Film,
  Play,
  Plus,
  Star,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api, tmdbImageUrl } from "../lib/tauri";
import { useAppStore } from "../store/useAppStore";
import type {
  EpisodeInfo,
  MediaDetails,
  SeasonDetails,
  WatchProgress,
} from "../types/media";
import { MediaCard } from "./MediaCard";

export function DetailsModal() {
  const {
    selectedMedia,
    closeDetails,
    openDetails,
    isWatchlisted,
    toggleWatchlist,
    startPlayback,
    catalogVersion,
  } = useAppStore();

  const [details, setDetails] = useState<MediaDetails | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showTrailer, setShowTrailer] = useState(false);

  const [selectedSeason, setSelectedSeason] = useState(1);
  const [seasonDetails, setSeasonDetails] = useState<SeasonDetails | null>(null);
  const [seasonLoading, setSeasonLoading] = useState(false);
  const [episodeProgress, setEpisodeProgress] = useState<WatchProgress[]>([]);
  const [movieProgress, setMovieProgress] = useState<WatchProgress | null>(null);

  useEffect(() => {
    if (!selectedMedia) {
      setDetails(null);
      setShowTrailer(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setShowTrailer(false);
    setSeasonDetails(null);

    api
      .tmdbGetDetails(selectedMedia.id, selectedMedia.mediaType)
      .then(async (data) => {
        if (cancelled) return;
        setDetails(data);
        setLoading(false);

        if (data.mediaType === "tv") {
          const firstSeason = data.seasons[0]?.seasonNumber ?? 1;
          setSelectedSeason(firstSeason);
          const progressList = await api.getShowProgress(data.id).catch(() => []);
          if (!cancelled) setEpisodeProgress(progressList);
        } else {
          const mp = await api
            .getWatchProgress(data.id, "movie", 0, 0)
            .catch(() => null);
          if (!cancelled) setMovieProgress(mp);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoading(false);
        setError(
          typeof err === "object" && err !== null && "message" in err
            ? String((err as { message: unknown }).message)
            : String(err)
        );
      });

    return () => {
      cancelled = true;
    };
  }, [selectedMedia, catalogVersion]);

  useEffect(() => {
    if (!details || details.mediaType !== "tv") return;
    let cancelled = false;
    setSeasonLoading(true);
    api
      .tmdbGetSeason(details.id, selectedSeason)
      .then((s) => {
        if (!cancelled) {
          setSeasonDetails(s);
          setSeasonLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setSeasonLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [details, selectedSeason]);

  useEffect(() => {
    if (!selectedMedia) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeDetails();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedMedia, closeDetails]);

  const progressMap = useMemo(() => {
    const map = new Map<string, WatchProgress>();
    for (const p of episodeProgress) {
      map.set(`${p.season}-${p.episode}`, p);
    }
    return map;
  }, [episodeProgress]);

  if (!selectedMedia) return null;

  const inList = details ? isWatchlisted(details.id, details.mediaType) : false;

  const playEpisode = (ep: EpisodeInfo) => {
    if (!details) return;
    const episodes = seasonDetails?.episodes ?? [];
    const idx = episodes.findIndex((e) => e.episodeNumber === ep.episodeNumber);
    const nextEp = idx >= 0 && idx + 1 < episodes.length ? episodes[idx + 1] : null;
    const existing = progressMap.get(`${ep.seasonNumber}-${ep.episodeNumber}`);

    startPlayback({
      tmdbId: details.id,
      mediaType: "tv",
      title: details.title,
      season: ep.seasonNumber,
      episode: ep.episodeNumber,
      episodeTitle: ep.name,
      posterPath: details.posterPath,
      backdropPath: details.backdropPath,
      resumePositionSecs:
        existing && !existing.completed ? existing.positionSecs : 0,
      totalEpisodesInSeason: episodes.length,
      nextEpisode: nextEp
        ? {
            season: nextEp.seasonNumber,
            episode: nextEp.episodeNumber,
            title: nextEp.name,
          }
        : null,
    });
  };

  const handlePrimaryPlay = () => {
    if (!details) return;
    if (details.mediaType === "tv") {
      const firstEp = seasonDetails?.episodes[0];
      if (firstEp) {
        playEpisode(firstEp);
      } else {
        startPlayback({
          tmdbId: details.id,
          mediaType: "tv",
          title: details.title,
          season: selectedSeason,
          episode: 1,
          posterPath: details.posterPath,
          backdropPath: details.backdropPath,
        });
      }
    } else {
      startPlayback({
        tmdbId: details.id,
        mediaType: "movie",
        title: details.title,
        season: 0,
        episode: 0,
        posterPath: details.posterPath,
        backdropPath: details.backdropPath,
        resumePositionSecs:
          movieProgress && !movieProgress.completed
            ? movieProgress.positionSecs
            : 0,
      });
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md overflow-y-auto flex justify-center p-2 sm:p-4 md:p-8"
      onClick={closeDetails}
    >
      <div
        className="relative w-full max-w-5xl bg-[#141414] border border-[var(--ff-border-strong)] rounded-xl overflow-hidden shadow-2xl my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={closeDetails}
          className="absolute top-3.5 right-3.5 z-30 p-2 rounded-lg bg-[#0B0B0B]/75 hover:bg-[#0B0B0B] text-[#FFFFFF] border border-[var(--ff-border-strong)] transition-colors cursor-pointer"
        >
          <X className="w-4.5 h-4.5" />
        </button>

        {loading && (
          <div className="p-10 space-y-6 animate-pulse">
            <div className="h-72 rounded-xl bg-white/8" />
            <div className="h-8 w-1/2 rounded bg-white/10" />
            <div className="h-20 rounded bg-white/8" />
          </div>
        )}

        {error && (
          <div className="p-10 text-center space-y-3">
            <p className="text-red-400 text-sm">{error}</p>
            <button
              onClick={closeDetails}
              className="px-4 py-2 rounded-lg bg-white/10 text-white text-sm"
            >
              Close
            </button>
          </div>
        )}

        {details && !loading && (
          <>
            {/* Backdrop / Trailer Header */}
            <div className="relative h-[230px] sm:h-[380px] bg-black">
              {showTrailer && details.trailerKey ? (
                <iframe
                  src={`https://www.youtube-nocookie.com/embed/${details.trailerKey}?autoplay=1&rel=0`}
                  title={`${details.title} Trailer`}
                  className="w-full h-full border-0"
                  allow="autoplay; encrypted-media; picture-in-picture"
                  allowFullScreen
                />
              ) : (
                <>
                  {tmdbImageUrl(details.backdropPath, "w1280") && (
                    <img
                      src={tmdbImageUrl(details.backdropPath, "w1280")!}
                      alt={details.title}
                      className="w-full h-full object-cover"
                    />
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-[#141414] via-[#141414]/45 to-transparent" />
                </>
              )}

              {!showTrailer && (
                <div className="absolute bottom-4 sm:bottom-6 left-4 sm:left-6 right-14 sm:right-16 space-y-2 sm:space-y-3">
                  <h2 className="text-2xl sm:text-4xl font-semibold text-[#FFFFFF] tracking-[-0.025em] leading-tight">
                    {details.title}
                  </h2>
                  {details.tagline && (
                    <p className="text-sm text-[#D4D4D4] italic">{details.tagline}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <button
                      onClick={handlePrimaryPlay}
                      className="flex items-center gap-2 px-6 py-2.5 rounded-lg bg-[#FFFFFF] text-[#0B0B0B] font-semibold text-sm hover:bg-[#E5E5E5] transition-colors cursor-pointer"
                    >
                      <Play className="w-4 h-4 fill-[#0B0B0B]" />
                      <span>
                        {movieProgress && !movieProgress.completed && movieProgress.positionSecs > 5
                          ? "Resume"
                          : "Play"}
                      </span>
                    </button>

                    <button
                      onClick={() =>
                        toggleWatchlist({
                          tmdbId: details.id,
                          mediaType: details.mediaType,
                          title: details.title,
                          posterPath: details.posterPath,
                          backdropPath: details.backdropPath,
                          voteAverage: details.voteAverage,
                          releaseDate: details.releaseDate,
                        })
                      }
                      className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-white/12 hover:bg-white/20 backdrop-blur-md border border-[var(--ff-border-strong)] text-white text-sm font-semibold cursor-pointer"
                    >
                      {inList ? (
                        <>
                          <Check className="w-4 h-4 text-[#46D369]" />
                          <span>In My List</span>
                        </>
                      ) : (
                        <>
                          <Plus className="w-4 h-4" />
                          <span>My List</span>
                        </>
                      )}
                    </button>

                    {details.trailerKey && (
                      <button
                        onClick={() => setShowTrailer(true)}
                        className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-black/60 hover:bg-black/80 border border-[var(--ff-border-strong)] text-[#F0F0F0] text-sm font-medium cursor-pointer"
                      >
                        <Film className="w-4 h-4" />
                        <span>Trailer</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="p-4 sm:p-6 md:p-8 space-y-6 sm:space-y-8">
              {/* Metadata & Synopsis */}
              <div className="grid md:grid-cols-3 gap-6">
                <div className="md:col-span-2 space-y-3">
                  <div className="flex flex-wrap items-center gap-3 text-xs font-medium text-[#D4D4D4]">
                    {details.voteAverage > 0 && (
                      <span className="flex items-center gap-1 text-amber-400 font-semibold">
                        <Star className="w-3.5 h-3.5 fill-amber-400" />
                        {details.voteAverage.toFixed(1)}
                      </span>
                    )}
                    {details.releaseDate && (
                      <span>{details.releaseDate.slice(0, 4)}</span>
                    )}
                    {details.runtime && (
                      <span className="flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5 text-[#A3A3A3]" />
                        {details.runtime} min
                      </span>
                    )}
                    {details.status && (
                      <span className="px-2 py-0.5 rounded bg-white/8 text-[#D4D4D4]">
                        {details.status}
                      </span>
                    )}
                  </div>
                  <p className="text-sm sm:text-base text-[#D4D4D4] leading-relaxed">
                    {details.overview || "No synopsis available."}
                  </p>
                </div>

                <div className="space-y-2.5 text-xs text-[#A3A3A3]">
                  {details.genres.length > 0 && (
                    <div>
                      <span className="text-[#737373] block mb-1">Genres</span>
                      <div className="flex flex-wrap gap-1.5">
                        {details.genres.map((g) => (
                          <span
                            key={g.id}
                            className="px-2.5 py-1 rounded-md bg-white/6 text-[#F0F0F0] border border-[var(--ff-border)]"
                          >
                            {g.name}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Cast */}
              {details.cast.length > 0 && (
                <div className="space-y-3">
                  <h3 className="text-sm font-bold uppercase tracking-wider text-[#A3A3A3]">
                    Top Cast
                  </h3>
                  <div
                    className="flex gap-3 overflow-x-auto pb-2"
                    style={{ scrollbarWidth: "none" }}
                  >
                    {details.cast.map((actor) => {
                      const img = tmdbImageUrl(actor.profilePath, "w185");
                      return (
                        <div
                          key={actor.id}
                          className="flex-shrink-0 w-24 text-center space-y-1.5"
                        >
                          <div className="w-20 h-20 mx-auto rounded-full overflow-hidden bg-[#1F1F1F] border border-[var(--ff-border)]">
                            {img ? (
                              <img
                                src={img}
                                alt={actor.name}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center text-[#737373] text-xs font-bold">
                                {actor.name.slice(0, 2).toUpperCase()}
                              </div>
                            )}
                          </div>
                          <p className="text-xs font-medium text-[#F0F0F0] truncate">
                            {actor.name}
                          </p>
                          {actor.character && (
                            <p className="text-[11px] text-[#737373] truncate">
                              {actor.character}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* TV Seasons & Episodes */}
              {details.mediaType === "tv" && details.seasons.length > 0 && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-4">
                    <h3 className="text-lg font-bold text-white">Episodes</h3>
                    <select
                      value={selectedSeason}
                      onChange={(e) => setSelectedSeason(Number(e.target.value))}
                      className="px-4 py-2 rounded-lg bg-[#1A1A23] border border-[var(--ff-border-strong)] text-sm text-white focus:outline-none"
                    >
                      {details.seasons.map((s) => (
                        <option key={s.id} value={s.seasonNumber}>
                          {s.name} ({s.episodeCount} Episodes)
                        </option>
                      ))}
                    </select>
                  </div>

                  {seasonLoading ? (
                    <div className="space-y-3">
                      {Array.from({ length: 4 }).map((_, i) => (
                        <div
                          key={i}
                          className="h-24 rounded-xl bg-white/5 animate-pulse"
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                      {seasonDetails?.episodes.map((ep) => {
                        const prog = progressMap.get(
                          `${ep.seasonNumber}-${ep.episodeNumber}`
                        );
                        const pct =
                          prog && prog.durationSecs > 0
                            ? Math.min(
                                100,
                                Math.round((prog.positionSecs / prog.durationSecs) * 100)
                              )
                            : 0;
                        const still = tmdbImageUrl(ep.stillPath, "w342");

                        return (
                          <div
                            key={ep.id}
                            onClick={() => playEpisode(ep)}
                            className="group flex flex-col sm:flex-row gap-4 p-3 rounded-xl bg-[#16161F] hover:bg-[#1E1E2A] border border-[var(--ff-border)] hover:border-white/20 transition-all cursor-pointer"
                          >
                            <div className="relative w-full sm:w-44 aspect-video rounded-lg overflow-hidden bg-[#1F1F1F] shrink-0">
                              {still && (
                                <img
                                  src={still}
                                  alt={ep.name}
                                  className="w-full h-full object-cover"
                                />
                              )}
                              <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                                <div className="w-9 h-9 rounded-full bg-white text-black flex items-center justify-center">
                                  <Play className="w-4 h-4 fill-black ml-0.5" />
                                </div>
                              </div>
                              {pct > 0 && (
                                <div className="absolute bottom-0 inset-x-0 h-1 bg-white/20">
                                  <div
                                    className={`h-full ${
                                      prog?.completed ? "bg-[#46D369]" : "bg-[#E50914]"
                                    }`}
                                    style={{ width: `${prog?.completed ? 100 : pct}%` }}
                                  />
                                </div>
                              )}
                            </div>

                            <div className="flex-1 min-w-0 flex flex-col justify-center space-y-1">
                              <div className="flex items-center justify-between gap-2">
                                <h4 className="font-semibold text-sm text-white truncate">
                                  {ep.episodeNumber}. {ep.name}
                                </h4>
                                <div className="flex items-center gap-2 shrink-0 text-xs text-[#A3A3A3]">
                                  {prog?.completed && (
                                    <span className="flex items-center gap-1 text-[#46D369] font-medium">
                                      <CheckCircle2 className="w-3.5 h-3.5" />
                                      Watched
                                    </span>
                                  )}
                                  {ep.runtime && <span>{ep.runtime}m</span>}
                                </div>
                              </div>
                              <p className="text-xs text-[#A3A3A3] line-clamp-2 leading-relaxed">
                                {ep.overview || "No episode description."}
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Similar Titles */}
              {details.similar.length > 0 && (
                <div className="space-y-3">
                  <h3 className="text-lg font-bold text-white">More Like This</h3>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4 justify-items-center">
                    {details.similar.slice(0, 8).map((sim) => (
                      <div
                        key={sim.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          openDetails(sim.id, sim.mediaType);
                        }}
                      >
                        <MediaCard item={sim} />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
