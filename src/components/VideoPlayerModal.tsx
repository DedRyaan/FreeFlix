import Hls from "hls.js";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronsLeft,
  ChevronsRight,
  FastForward,
  ListVideo,
  Loader2,
  Maximize,
  Maximize2,
  Minimize,
  Monitor,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  Settings2,
  SkipForward,
  Sparkles,
  Sun,
  Undo2,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  enterAndroidFullscreenLandscape,
  enterAndroidPortraitPlayer,
  enterMobilePipMode,
  exitAndroidFullscreenToBrowse,
  exitAndroidPlayerMode,
  getAndroidMediaVolume,
  getAndroidScreenBrightness,
  hasNativeIspBypass,
  hasNativeMediaVolume,
  hasNativeScreenBrightness,
  isAndroidPlatform,
  isTouchPhoneViewport,
  setAndroidIspBypassEnabled,
  setAndroidMediaVolume,
  setAndroidScreenBrightness,
  supportsMobilePip,
  syncAndroidPlaybackState,
} from "../lib/androidBridge";
import { api, tmdbImageUrl } from "../lib/tauri";
import { useAppStore } from "../store/useAppStore";
import type {
  EpisodeInfo,
  MediaDetails,
  MediaItem,
  SeasonSummary,
  WatchProgress,
} from "../types/media";
import { PlayerPortraitPanel } from "./PlayerPortraitPanel";
import { PostPlayOverlay } from "./PostPlayOverlay";

function formatTime(secs: number): string {
  if (!Number.isFinite(secs) || secs < 0) return "0:00";
  const total = Math.floor(secs);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

interface QualityOption {
  index: number;
  label: string;
  height: number;
}

interface TrackOption {
  index: number;
  label: string;
  lang: string;
}

const LANGUAGE_OPTIONS = [
  { code: "en", label: "English" },
  { code: "es", label: "Spanish" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
  { code: "it", label: "Italian" },
  { code: "pt", label: "Portuguese" },
  { code: "ja", label: "Japanese" },
  { code: "ko", label: "Korean" },
  { code: "hi", label: "Hindi" },
  { code: "ar", label: "Arabic" },
  { code: "off", label: "Subtitles Off" },
];

export function VideoPlayerModal() {
  const {
    playerSession,
    resolvedSources,
    activeSourceIndex,
    resolvingStream,
    streamError,
    settings,
    homeFeed,
    isPipMode,
    isMobileMiniPlayer,
    setIsMobileMiniPlayer,
    closePlayer,
    startPlayback,
    openDetails,
    isWatchlisted,
    toggleWatchlist,
    setActiveSourceIndex,
    setStreamResolutionResult,
    setResolvingStream,
    saveSettings,
  } = useAppStore();

  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const seekTimestampRef = useRef<number>(0);
  const videoAspectRef = useRef<number | undefined>(undefined);
  const embedResumePendingRef = useRef<boolean>(false);
  const embedAutoplayPendingRef = useRef<boolean>(false);
  const embedProgressRef = useRef<{ position: number; duration: number }>({
    position: 0,
    duration: 0,
  });
  const lastEmbedSaveAtRef = useRef<number>(0);

  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [hudActivityNonce, setHudActivityNonce] = useState(0);

  const [qualities, setQualities] = useState<QualityOption[]>([]);
  const [selectedQuality, setSelectedQuality] = useState<number>(-1);
  const [audioTracks, setAudioTracks] = useState<TrackOption[]>([]);
  const [selectedAudio, setSelectedAudio] = useState<number>(0);
  const [subtitleTracks, setSubtitleTracks] = useState<TrackOption[]>([]);
  const [selectedSubtitle, setSelectedSubtitle] = useState<number>(-1);
  const [subtitleSize, setSubtitleSize] = useState<"sm" | "md" | "lg">("md");
  const [subtitleDelay, setSubtitleDelay] = useState<number>(0);
  const [activeCueText, setActiveCueText] = useState<string>("");

  const [embedLang, setEmbedLang] = useState<string>("en");
  const [embedReloadKey, setEmbedReloadKey] = useState<number>(0);
  const [useIspTunnel, setUseIspTunnel] = useState<boolean>(false);

  const [autoSkipIntro, setAutoSkipIntro] = useState<boolean>(true);
  const [introWindow, setIntroWindow] = useState<{ start: number; end: number } | null>(null);
  const [creditsStartSecs, setCreditsStartSecs] = useState<number | null>(null);
  const [introSourceLabel, setIntroSourceLabel] = useState<string>("");
  const [segmentsLoaded, setSegmentsLoaded] = useState<boolean>(false);
  const [introSkipped, setIntroSkipped] = useState<boolean>(false);
  const [introToast, setIntroToast] = useState<{ prevPos: number; targetPos: number } | null>(
    null
  );

  const [openMenu, setOpenMenu] = useState<"settings" | "episodes" | null>(null);
  const [settingsTab, setSettingsTab] = useState<"playback" | "server" | "captions">(
    "playback"
  );
  const [seekPulse, setSeekPulse] = useState<{
    side: "left" | "right";
    totalSecs: number;
    key: number;
  } | null>(null);
  const [scrubPreview, setScrubPreview] = useState<{
    active: boolean;
    baseTime: number;
    previewTime: number;
    deltaSecs: number;
  } | null>(null);
  const [screenBrightness, setScreenBrightness] = useState<number>(1);
  const [hudMeter, setHudMeter] = useState<{
    kind: "volume" | "brightness";
    value: number;
    visible: boolean;
  } | null>(null);
  const latestScrubTimeRef = useRef<number>(0);
  const lastHudShownAtRef = useRef<number>(0);
  const lastTouchAtRef = useRef<number>(0);
  const gestureRef = useRef<{
    pointerId: number | null;
    startX: number;
    startY: number;
    startRatio: number;
    stageHeight: number;
    baseTime: number;
    moved: boolean;
    mode: "none" | "vertical" | "scrub";
    verticalKind: "brightness" | "volume" | null;
    verticalStartVal: number;
    longPressTriggered: boolean;
    longPressTimer: number | null;
    singleTapTimer: number | null;
    lastTapSide: "left" | "right" | null;
    lastTapAt: number;
    accumulatedSecs: number;
    pulseResetTimer: number | null;
    meterFadeTimer: number | null;
    meterClearTimer: number | null;
  }>({
    pointerId: null,
    startX: 0,
    startY: 0,
    startRatio: 0.5,
    stageHeight: 360,
    baseTime: 0,
    moved: false,
    mode: "none",
    verticalKind: null,
    verticalStartVal: 1,
    longPressTriggered: false,
    longPressTimer: null,
    singleTapTimer: null,
    lastTapSide: null,
    lastTapAt: 0,
    accumulatedSecs: 0,
    pulseResetTimer: null,
    meterFadeTimer: null,
    meterClearTimer: null,
  });
  const [cleanEmbedHud, setCleanEmbedHud] = useState<boolean>(true);
  const [embedStreamStarted, setEmbedStreamStarted] = useState<boolean>(false);
  const [videoFit, setVideoFit] = useState<"contain" | "cover">("contain");
  const [hostCapabilities, setHostCapabilities] = useState<{
    providerHint: string;
    qualities: QualityOption[];
    currentQuality: number;
    subtitles: TrackOption[];
    currentSubtitle: number;
    audioTracks: TrackOption[];
    currentAudio: number;
    hasHostSettings: boolean;
    hasHostCaptions: boolean;
  }>({
    providerHint: "native",
    qualities: [],
    currentQuality: -1,
    subtitles: [],
    currentSubtitle: -1,
    audioTracks: [],
    currentAudio: 0,
    hasHostSettings: false,
    hasHostCaptions: false,
  });
  const [seasonsList, setSeasonsList] = useState<SeasonSummary[]>([]);
  const [mediaDetails, setMediaDetails] = useState<MediaDetails | null>(null);
  const [drawerSeason, setDrawerSeason] = useState<number>(1);
  const [drawerEpisodes, setDrawerEpisodes] = useState<EpisodeInfo[]>([]);
  const [loadingEpisodes, setLoadingEpisodes] = useState<boolean>(false);
  const [showProgressMap, setShowProgressMap] = useState<Record<string, WatchProgress>>({});
  const [playbackFinished, setPlaybackFinished] = useState<boolean>(false);
  const [isPortraitViewport, setIsPortraitViewport] = useState<boolean>(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(orientation: portrait)").matches
      : false
  );
  const [isNarrowScreen, setIsNarrowScreen] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth < 900 : false
  );
  const [failoverNotice, setFailoverNotice] = useState<string | null>(null);
  const [slowStreamHint, setSlowStreamHint] = useState<boolean>(false);
  const [nextEpisodeInfo, setNextEpisodeInfo] = useState<{
    season: number;
    episode: number;
    title: string;
  } | null>(null);
  const [countdownSecs, setCountdownSecs] = useState<number | null>(null);
  const [countdownCancelled, setCountdownCancelled] = useState(false);

  const activeSource = resolvedSources[activeSourceIndex] ?? null;
  const isEmbedSource = activeSource?.sourceType === "embed";
  const isPrimeWire = activeSource?.providerName === "PrimeWire";
  const isVidFast = activeSource?.providerName === "VidFast";
  const isVidLink = activeSource?.providerName === "VidLink";
  const isVidSrc = activeSource?.providerName === "VidSrc";
  const isVidCore = activeSource?.providerName === "VidCore";
  const supportsLanguageParam = isVidFast || isVidSrc || isVidCore;
  const activeQualities = isEmbedSource ? hostCapabilities.qualities : qualities;
  const activeSubtitles = isEmbedSource ? hostCapabilities.subtitles : subtitleTracks;
  const activeAudioTracks = isEmbedSource ? hostCapabilities.audioTracks : audioTracks;
  const autoSkipCredits = settings?.auto_skip_credits !== "false";
  const isAndroid = isAndroidPlatform();
  const isTouchUi = isAndroid || isNarrowScreen || isTouchPhoneViewport();
  const isPhoneLayout = isAndroid || isNarrowScreen;
  const showPortraitCompanion =
    !isPipMode && !isMobileMiniPlayer && isPhoneLayout && isPortraitViewport;
  const isMobileShell = isAndroid || isPhoneLayout;
  const canUseOsPip = isAndroid && supportsMobilePip(videoRef.current);

  const suggestedWatches: MediaItem[] = useMemo(() => {
    const base = mediaDetails?.similar?.length
      ? mediaDetails.similar
      : [
          ...(homeFeed?.trending ?? []),
          ...(playerSession?.mediaType === "tv"
            ? homeFeed?.topRatedTv ?? []
            : homeFeed?.popularMovies ?? []),
        ];
    const seen = new Set<string>();
    const out: MediaItem[] = [];
    for (const item of base) {
      if (item.id === playerSession?.tmdbId && item.mediaType === playerSession?.mediaType) {
        continue;
      }
      const key = `${item.mediaType}-${item.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
      if (out.length >= 10) break;
    }
    return out;
  }, [mediaDetails, homeFeed, playerSession?.tmdbId, playerSession?.mediaType]);

  // Track device orientation and viewport width for mobile Portrait <-> Landscape switching
  useEffect(() => {
    const updateViewport = () => {
      const portrait = window.matchMedia("(orientation: portrait)").matches;
      setIsPortraitViewport(portrait);
      setIsNarrowScreen(window.innerWidth < 900);
      if (isAndroid) {
        setIsFullscreen(!portrait);
      }
    };
    updateViewport();
    window.addEventListener("resize", updateViewport);
    window.addEventListener("orientationchange", updateViewport);
    return () => {
      window.removeEventListener("resize", updateViewport);
      window.removeEventListener("orientationchange", updateViewport);
    };
  }, [isAndroid]);

  // Keep Android native PiP auto-enter & aspect ratio synced with live playback state
  useEffect(() => {
    if (!isAndroid) return;
    syncAndroidPlaybackState(
      Boolean(playerSession && playing && !playbackFinished && !streamError),
      videoAspectRef.current
    );
  }, [isAndroid, playerSession, playing, playbackFinished, streamError]);

  // Automatically enter landscape immersive fullscreen when playing on Android
  useEffect(() => {
    if (!playerSession) return;
    if (isAndroid) {
      enterAndroidFullscreenLandscape();
      setIsFullscreen(true);
      const t = window.setTimeout(() => {
        enterAndroidFullscreenLandscape();
      }, 150);
      return () => {
        window.clearTimeout(t);
        exitAndroidPlayerMode();
      };
    }
  }, [playerSession?.tmdbId, isAndroid]);

  // Sync defaults from settings when session opens
  useEffect(() => {
    if (!playerSession) return;
    setEmbedLang(settings?.default_subtitle_lang || "en");
    const skipEnabled = settings?.auto_skip_intro !== "false";
    setAutoSkipIntro(skipEnabled);
    setIntroWindow(null);
    setCreditsStartSecs(null);
    setIntroSourceLabel("");
    setSegmentsLoaded(false);
    setIntroSkipped(false);
    setControlsVisible(true);
    setHudActivityNonce((n) => n + 1);
    setIntroToast(null);
    setPlaybackFinished(false);
    setPlaybackRate(1);
    setEmbedReloadKey(0);
    const defaultTunnel = settings?.isp_tunnel_mode === "always";
    setUseIspTunnel(defaultTunnel);
    setAndroidIspBypassEnabled(defaultTunnel);
    setEmbedStreamStarted(false);
    setVideoFit("contain");
    setHostCapabilities({
      providerHint: "native",
      qualities: [],
      currentQuality: -1,
      subtitles: [],
      currentSubtitle: -1,
      audioTracks: [],
      currentAudio: 0,
      hasHostSettings: false,
      hasHostCaptions: false,
    });
    videoAspectRef.current = undefined;
    setDrawerSeason(playerSession.season || 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playerSession?.tmdbId, playerSession?.mediaType, playerSession?.season, playerSession?.episode]);

  // Keep native Android WebView DoH pass-through synced with Bypass ISP state
  useEffect(() => {
    setAndroidIspBypassEnabled(Boolean(playerSession && isEmbedSource && useIspTunnel));
    return () => {
      setAndroidIspBypassEnabled(false);
    };
  }, [playerSession, isEmbedSource, useIspTunnel]);

  // Load media details (synopsis, seasons, suggested watches) and TV progress for both Movies & TV
  useEffect(() => {
    if (!playerSession) {
      setMediaDetails(null);
      setSeasonsList([]);
      setDrawerEpisodes([]);
      setShowProgressMap({});
      return;
    }
    let cancelled = false;
    const progressPromise =
      playerSession.mediaType === "tv"
        ? api.getShowProgress(playerSession.tmdbId).catch(() => [] as WatchProgress[])
        : Promise.resolve([] as WatchProgress[]);

    Promise.all([
      api.tmdbGetDetails(playerSession.tmdbId, playerSession.mediaType).catch(() => null),
      progressPromise,
    ])
      .then(([details, progList]) => {
        if (cancelled) return;
        setMediaDetails(details);
        setSeasonsList(details?.seasons || []);
        const map: Record<string, WatchProgress> = {};
        for (const p of progList) {
          map[`${p.season}-${p.episode}`] = p;
        }
        setShowProgressMap(map);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [playerSession?.tmdbId, playerSession?.mediaType, playerSession?.season, playerSession?.episode]);

  // Load episodes for selected season whenever player opens for TV or drawer season changes
  useEffect(() => {
    if (!playerSession || playerSession.mediaType !== "tv") return;
    let cancelled = false;
    setLoadingEpisodes(true);
    api
      .tmdbGetSeason(playerSession.tmdbId, drawerSeason)
      .then((res) => {
        if (!cancelled) {
          setDrawerEpisodes(res.episodes || []);
          setLoadingEpisodes(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDrawerEpisodes([]);
          setLoadingEpisodes(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [playerSession?.tmdbId, playerSession?.mediaType, drawerSeason]);

  // Fetch exact intro & credits timestamps from TheIntroDB alongside stream resolution
  useEffect(() => {
    if (!playerSession) return;
    let cancelled = false;
    api
      .getMediaSegments({
        tmdbId: playerSession.tmdbId,
        mediaType: playerSession.mediaType,
        season: playerSession.mediaType === "tv" ? playerSession.season : undefined,
        episode: playerSession.mediaType === "tv" ? playerSession.episode : undefined,
      })
      .then((segs) => {
        if (cancelled) return;
        if (segs.intro && segs.intro.endSecs > segs.intro.startSecs) {
          setIntroWindow({
            start: Math.max(0, segs.intro.startSecs),
            end: segs.intro.endSecs,
          });
          setIntroSourceLabel(segs.source || "TheIntroDB");
        }
        if (segs.credits && segs.credits.startSecs > 30) {
          setCreditsStartSecs(segs.credits.startSecs);
        }
        setSegmentsLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setSegmentsLoaded(true);
      });

    return () => {
      cancelled = true;
    };
  }, [
    playerSession?.tmdbId,
    playerSession?.mediaType,
    playerSession?.season,
    playerSession?.episode,
  ]);

  const embedUrl = useMemo(() => {
    if (!activeSource || activeSource.sourceType !== "embed") return null;
    // Wait briefly for TheIntroDB timestamps before rendering PrimeWire/VidFast/VidLink iframe so startAt uses exact intro end
    if (!segmentsLoaded && (isPrimeWire || isVidFast || isVidLink)) return null;

    try {
      const u = new URL(activeSource.url);
      let startAt = Math.floor(seekTimestampRef.current);

      // For PrimeWire / VidFast / VidLink TV episodes starting near 0 with Auto Skip Intro enabled
      // and a verified intro starting near 0 (<= 5s), jump past exact intro at initial load.
      if (
        (isPrimeWire || isVidFast || isVidLink) &&
        playerSession?.mediaType === "tv" &&
        autoSkipIntro &&
        !introSkipped &&
        startAt < 3 &&
        introWindow !== null &&
        introWindow.start <= 5 &&
        introWindow.end > 3
      ) {
        startAt = Math.ceil(introWindow.end);
      }

      if (isPrimeWire) {
        // 'a=1' disables PrimeSrc splash popup redirect, 'autoplay=1' starts next episode automatically
        u.searchParams.set("a", "1");
        u.searchParams.set("autoplay", "1");
        if (startAt > 2) u.searchParams.set("startAt", String(startAt));
      } else if (isVidFast) {
        u.searchParams.set("autoPlay", "true");
        u.searchParams.set("theme", "E50914");
        u.searchParams.set("nextButton", "false");
        u.searchParams.set("autoNext", "false");
        if (startAt > 2) u.searchParams.set("startAt", String(startAt));
        if (embedLang && embedLang !== "off") u.searchParams.set("sub", embedLang);
      } else if (isVidLink) {
        u.searchParams.set("primaryColor", "E50914");
        u.searchParams.set("secondaryColor", "14141A");
        u.searchParams.set("iconColor", "FFFFFF");
        u.searchParams.set("icons", "vid");
        u.searchParams.set("autoplay", "true");
        u.searchParams.set("nextbutton", "false");
        u.searchParams.set("title", "true");
        u.searchParams.set("poster", "false");
        if (startAt > 2) u.searchParams.set("startAt", String(startAt));
      } else if (isVidCore) {
        u.searchParams.set("autoplay", "1");
        u.searchParams.set("theme", "E50914");
        u.searchParams.set("color", "E50914");
        if (startAt > 2) u.searchParams.set("startAt", String(startAt));
        if (embedLang && embedLang !== "off") u.searchParams.set("lang", embedLang);
      } else {
        // VidSrc parameters
        u.searchParams.set("autoplay", "1");
        u.searchParams.set("autonext", "0");
        if (startAt > 2) u.searchParams.set("startAt", String(startAt));
        if (embedLang && embedLang !== "off") u.searchParams.set("ds_lang", embedLang);
      }
      const resolvedUrl = u.toString();
      const nativeIsp = hasNativeIspBypass();
      setAndroidIspBypassEnabled(Boolean(useIspTunnel));
      if (useIspTunnel && !nativeIsp && activeSource.tunnelUrl) {
        const tunnelOrigin = new URL(activeSource.tunnelUrl).origin;
        return `${tunnelOrigin}/t/${u.protocol.replace(":", "")}/${u.host}${u.pathname}${u.search}`;
      }
      return resolvedUrl;
    } catch {
      return useIspTunnel && !hasNativeIspBypass() && activeSource.tunnelUrl
        ? activeSource.tunnelUrl
        : activeSource.proxiedUrl;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeSource,
    segmentsLoaded,
    isPrimeWire,
    isVidFast,
    isVidLink,
    isVidCore,
    embedLang,
    embedReloadKey,
    useIspTunnel,
    playerSession?.tmdbId,
    playerSession?.season,
    playerSession?.episode,
  ]);

  // Clear any legacy assumption: intro skipping is triggered live when playback reports timeupdate in introWindow.

  // Persist current playback progress to SQLite
  const saveProgress = useCallback(
    (forcePosition?: number, forceDuration?: number) => {
      if (!playerSession) return;
      let pos = forcePosition;
      let dur = forceDuration;

      if (isEmbedSource) {
        pos = pos ?? embedProgressRef.current.position;
        dur = dur ?? embedProgressRef.current.duration;
      } else {
        const video = videoRef.current;
        if (!video) return;
        pos = pos ?? video.currentTime;
        dur = dur ?? (Number.isFinite(video.duration) ? video.duration : duration);
      }

      if (!pos || !Number.isFinite(pos) || pos < 1) return;

      api
        .upsertWatchProgress({
          tmdbId: playerSession.tmdbId,
          mediaType: playerSession.mediaType,
          season: playerSession.season,
          episode: playerSession.episode,
          positionSecs: pos,
          durationSecs: dur && dur > 0 ? dur : 0,
          title: playerSession.title,
          posterPath: playerSession.posterPath,
          backdropPath: playerSession.backdropPath,
          episodeTitle: playerSession.episodeTitle,
        })
        .then(() => {
          useAppStore.getState().scheduleAutoSync(150, true);
        })
        .catch(() => {});
    },
    [playerSession, duration, isEmbedSource]
  );

  // Resolve streams via Rust ProviderManager when playerSession opens
  useEffect(() => {
    if (!playerSession) return;
    let cancelled = false;
    seekTimestampRef.current = playerSession.resumePositionSecs || 0;
    embedResumePendingRef.current = (playerSession.resumePositionSecs || 0) > 5;
    embedProgressRef.current = {
      position: playerSession.resumePositionSecs || 0,
      duration: 0,
    };
    lastEmbedSaveAtRef.current = 0;
    setCountdownSecs(null);
    setCountdownCancelled(false);
    setOpenMenu(null);
    setFailoverNotice(null);

    if (playerSession.directSources && playerSession.directSources.length > 0) {
      setStreamResolutionResult(playerSession.directSources, null);
      return;
    }

    setResolvingStream(true);

    api
      .resolveStreams({
        tmdbId: playerSession.tmdbId,
        mediaType: playerSession.mediaType,
        season: playerSession.mediaType === "tv" ? playerSession.season : undefined,
        episode: playerSession.mediaType === "tv" ? playerSession.episode : undefined,
        title: playerSession.title,
      })
      .then((sources) => {
        if (!cancelled) {
          setStreamResolutionResult(sources, null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          const msg =
            typeof err === "object" && err !== null && "message" in err
              ? String((err as { message: unknown }).message)
              : String(err);
          setStreamResolutionResult([], msg);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [playerSession, setResolvingStream, setStreamResolutionResult]);

  // Ensure we know the next episode for TV playback (for Auto-Next Episode)
  useEffect(() => {
    if (!playerSession || playerSession.mediaType !== "tv") {
      setNextEpisodeInfo(null);
      return;
    }
    if (playerSession.nextEpisode) {
      setNextEpisodeInfo(playerSession.nextEpisode);
      return;
    }
    let cancelled = false;
    api
      .tmdbGetSeason(playerSession.tmdbId, playerSession.season)
      .then(async (season) => {
        if (cancelled) return;
        const nextEp = season.episodes.find(
          (e) => e.episodeNumber === playerSession.episode + 1
        );
        if (nextEp) {
          setNextEpisodeInfo({
            season: nextEp.seasonNumber,
            episode: nextEp.episodeNumber,
            title: nextEp.name,
          });
          return;
        }
        // Check first episode of next season on season finale
        try {
          const nextSeason = await api.tmdbGetSeason(
            playerSession.tmdbId,
            playerSession.season + 1
          );
          if (cancelled) return;
          const firstNext = nextSeason.episodes.find((e) => e.episodeNumber === 1) ?? nextSeason.episodes[0];
          if (firstNext) {
            setNextEpisodeInfo({
              season: firstNext.seasonNumber,
              episode: firstNext.episodeNumber,
              title: firstNext.name,
            });
          } else {
            setNextEpisodeInfo(null);
          }
        } catch {
          if (!cancelled) setNextEpisodeInfo(null);
        }
      })
      .catch(() => {
        if (!cancelled) setNextEpisodeInfo(null);
      });

    return () => {
      cancelled = true;
    };
  }, [
    playerSession?.tmdbId,
    playerSession?.mediaType,
    playerSession?.season,
    playerSession?.episode,
  ]);

  const sendEmbedCommand = useCallback(
    (action: string, value?: number) => {
      const win = iframeRef.current?.contentWindow;
      if (!win) return;

      // Universal WebView2 cross-frame video bridge command
      if (action === "play" || action === "pause") {
        win.postMessage({ type: "FREEFLIX_VIDEO_CMD", command: action }, "*");
      } else if (action === "setCleanUI") {
        win.postMessage(
          { type: "FREEFLIX_VIDEO_CMD", command: "setCleanUI", value: Boolean(value) },
          "*"
        );
        return;
      } else if (action === "setPipFit") {
        win.postMessage(
          { type: "FREEFLIX_VIDEO_CMD", command: "setPipFit", value: Boolean(value) },
          "*"
        );
        return;
      } else if (action === "setFitCover") {
        win.postMessage(
          { type: "FREEFLIX_VIDEO_CMD", command: "setFit", value: value ? "cover" : "contain" },
          "*"
        );
        return;
      } else if (action === "queryCapabilities") {
        win.postMessage({ type: "FREEFLIX_VIDEO_CMD", command: "queryCapabilities" }, "*");
        return;
      } else if (
        (action === "setQuality" || action === "setSubtitle" || action === "setAudio") &&
        value !== undefined
      ) {
        win.postMessage({ type: "FREEFLIX_VIDEO_CMD", command: action, value }, "*");
        return;
      } else if (action === "volume" && value !== undefined) {
        win.postMessage({ type: "FREEFLIX_VIDEO_CMD", command: "setVolume", value }, "*");
      } else if (action === "mute" || action === "unmute") {
        win.postMessage(
          { type: "FREEFLIX_VIDEO_CMD", command: "mute", value: action === "mute" },
          "*"
        );
      } else if (action === "rate" && value !== undefined) {
        win.postMessage({ type: "FREEFLIX_VIDEO_CMD", command: "setRate", value }, "*");
      } else if (action.startsWith("seek")) {
        const rest = action.slice(4);
        let target = Number(rest);
        if (rest.startsWith("+") || rest.startsWith("-")) {
          target = Math.max(0, embedProgressRef.current.position + Number(rest));
        }
        if (Number.isFinite(target)) {
          win.postMessage({ type: "FREEFLIX_VIDEO_CMD", command: "seek", value: target }, "*");
        }
      }

      if (isPrimeWire) {
        if (action === "play" || action === "pause") {
          win.postMessage({ command: action }, "*");
        } else if (action === "mute" || action === "unmute") {
          win.postMessage({ command: "mute", muted: action === "mute" }, "*");
        } else if (action === "volume" && value !== undefined) {
          win.postMessage({ command: "volume", level: value }, "*");
        } else if (action.startsWith("seek")) {
          const rest = action.slice(4);
          let target = Number(rest);
          if (rest.startsWith("+") || rest.startsWith("-")) {
            target = Math.max(0, embedProgressRef.current.position + Number(rest));
          }
          if (Number.isFinite(target)) {
            win.postMessage({ command: "seek", time: target }, "*");
          }
        }
        return;
      }

      if (isVidSrc) {
        const payload =
          value !== undefined ? { player: true, action, value } : { player: true, action };
        win.postMessage(payload, "*");
      }
    },
    [isPrimeWire, isVidSrc]
  );

  // Skip Intro action (works on Native HLS/MP4 and all embed servers via cross-frame bridge)
  const performSkipIntro = useCallback(
    (targetPos: number) => {
      const prevPos = isEmbedSource
        ? embedProgressRef.current.position
        : videoRef.current?.currentTime ?? 0;

      const roundedTarget = Math.ceil(targetPos);
      setIntroSkipped(true);

      if (isEmbedSource) {
        sendEmbedCommand(`seek${roundedTarget}`);
        window.setTimeout(() => {
          if (embedProgressRef.current.position < roundedTarget - 3) {
            sendEmbedCommand(`seek${roundedTarget}`);
          }
        }, 650);
        embedProgressRef.current.position = roundedTarget;
        setCurrentTime(roundedTarget);
      } else if (videoRef.current) {
        videoRef.current.currentTime = targetPos;
        setCurrentTime(targetPos);
      }

      setIntroToast({ prevPos, targetPos: roundedTarget });
      window.setTimeout(() => setIntroToast(null), 6500);
    },
    [isEmbedSource, sendEmbedCommand]
  );

  const undoSkipIntro = useCallback(() => {
    if (!introToast) return;
    const backPos = introToast.prevPos;
    setIntroToast(null);
    if (isEmbedSource) {
      sendEmbedCommand(`seek${Math.floor(backPos)}`);
      embedProgressRef.current.position = backPos;
      setCurrentTime(backPos);
    } else if (videoRef.current) {
      videoRef.current.currentTime = backPos;
      setCurrentTime(backPos);
    }
  }, [introToast, isEmbedSource, sendEmbedCommand]);

  // Automatic failover to next resolved stream source at exact timestamp
  const triggerFailover = useCallback(() => {
    const video = videoRef.current;
    if (video && Number.isFinite(video.currentTime) && video.currentTime > 0) {
      seekTimestampRef.current = video.currentTime;
    }
    if (activeSourceIndex + 1 < resolvedSources.length) {
      const nextIdx = activeSourceIndex + 1;
      const nextSrc = resolvedSources[nextIdx];
      setActiveSourceIndex(nextIdx);
      setFailoverNotice(
        `Switched stream to ${nextSrc.providerName} (${nextSrc.quality})`
      );
      setTimeout(() => setFailoverNotice(null), 4000);
    }
  }, [activeSourceIndex, resolvedSources, setActiveSourceIndex]);

  // Initialize hls.js or native video playback when activeSource changes (non-embed sources)
  useEffect(() => {
    if (!activeSource || activeSource.sourceType === "embed") {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      setBuffering(false);
      return;
    }

    const video = videoRef.current;
    if (!video) return;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    setBuffering(true);
    setQualities([]);
    setAudioTracks([]);
    setSubtitleTracks([]);
    setSelectedQuality(-1);

    const applyResumeSeek = () => {
      if (seekTimestampRef.current > 2 && video) {
        video.currentTime = seekTimestampRef.current;
      }
    };

    if (activeSource.isHls && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        abrEwmaDefaultEstimate: 10_000_000,
        maxBufferLength: 60,
        maxMaxBufferLength: 120,
        maxBufferSize: 80 * 1000 * 1000,
        backBufferLength: 30,
        fragLoadingTimeOut: 20000,
        manifestLoadingTimeOut: 15000,
        fragLoadingMaxRetry: 3,
        levelLoadingMaxRetry: 3,
      });

      hlsRef.current = hls;
      hls.loadSource(activeSource.proxiedUrl);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
        const opts: QualityOption[] = data.levels.map((lvl, idx) => ({
          index: idx,
          height: lvl.height,
          label: lvl.height
            ? `${lvl.height}p`
            : `${Math.round(lvl.bitrate / 1000)} kbps`,
        }));
        setQualities(opts);

        const pref = settings?.preferred_quality;
        if (pref && pref !== "auto" && opts.length > 0) {
          const targetHeight = parseInt(pref, 10);
          const sorted = [...opts].sort((a, b) => b.height - a.height);
          const match =
            sorted.find((o) => o.height > 0 && o.height <= targetHeight) ??
            sorted[0];
          if (match) {
            hls.currentLevel = match.index;
            hls.nextLevel = match.index;
            setSelectedQuality(match.index);
          }
        }

        applyResumeSeek();
        video.play().catch(() => {});
      });

      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, (_evt, data) => {
        const tracks = data.audioTracks.map((t, idx) => ({
          index: idx,
          label: t.name || t.lang || `Audio ${idx + 1}`,
          lang: t.lang || "und",
        }));
        setAudioTracks(tracks);
        const prefLang = settings?.default_subtitle_lang;
        if (prefLang && prefLang !== "off") {
          const idx = tracks.findIndex((t) =>
            t.lang.toLowerCase().startsWith(prefLang.toLowerCase())
          );
          if (idx >= 0) {
            hls.audioTrack = idx;
            setSelectedAudio(idx);
          } else {
            setSelectedAudio(hls.audioTrack);
          }
        } else {
          setSelectedAudio(hls.audioTrack);
        }
      });

      hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, (_evt, data) => {
        const tracks = data.subtitleTracks.map((t, idx) => ({
          index: idx,
          label: t.name || t.lang || `Subtitle ${idx + 1}`,
          lang: t.lang || "en",
        }));
        setSubtitleTracks(tracks);

        const defaultLang = settings?.default_subtitle_lang || "en";
        if (defaultLang !== "off") {
          const idx = tracks.findIndex((t) =>
            t.lang.toLowerCase().startsWith(defaultLang.toLowerCase())
          );
          if (idx >= 0) {
            hls.subtitleTrack = idx;
            setSelectedSubtitle(idx);
          }
        }
      });

      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (data.fatal) {
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            hls.recoverMediaError();
          } else {
            triggerFailover();
          }
        }
      });

      return () => {
        hls.destroy();
        hlsRef.current = null;
      };
    } else {
      video.src = activeSource.proxiedUrl;
      const onLoaded = () => {
        applyResumeSeek();
        video.play().catch(() => {});
      };
      const onErr = () => triggerFailover();
      video.addEventListener("loadedmetadata", onLoaded);
      video.addEventListener("error", onErr);
      return () => {
        video.removeEventListener("loadedmetadata", onLoaded);
        video.removeEventListener("error", onErr);
      };
    }
  }, [activeSource, settings, triggerFailover]);

  // Unified handler for live embed time/status updates (PrimeWire, VidFast, VidLink, VidSrc, VidCore)
  const handleLivePlaybackUpdate = useCallback(
    (pos: number, dur: number, status: string) => {
      embedProgressRef.current = { position: pos, duration: dur };
      setCurrentTime(pos);
      if (dur > 0) setDuration(dur);

      if (status === "playing" || status === "play" || status === "timeupdate" || status === "loadedmetadata") {
        if (status === "playing" || status === "play" || (status === "timeupdate" && pos > 0)) {
          embedAutoplayPendingRef.current = false;
        }
        setPlaying(true);
        setBuffering(false);
        if (dur <= 0 || pos < dur - 3) {
          setPlaybackFinished(false);
        }

        // Enforce saved Continue Watching position on hosts that ignore ?startAt=
        if (embedResumePendingRef.current && seekTimestampRef.current > 5) {
          const resumeTarget = Math.floor(seekTimestampRef.current);
          if (pos < Math.max(3, resumeTarget - 5) && (dur <= 0 || resumeTarget < dur - 5)) {
            embedResumePendingRef.current = false;
            sendEmbedCommand(`seek${resumeTarget}`);
            return;
          }
          if (pos >= resumeTarget - 5) {
            embedResumePendingRef.current = false;
          }
        }

        // Auto skip intro when playback enters a verified [introWindow.start, introWindow.end - 3]
        if (
          playerSession?.mediaType === "tv" &&
          segmentsLoaded &&
          introWindow !== null &&
          autoSkipIntro &&
          !introSkipped &&
          !isVidCore &&
          pos >= Math.max(0.5, introWindow.start) &&
          pos < introWindow.end - 3
        ) {
          performSkipIntro(introWindow.end);
        }

        const now = Date.now();
        if (now - lastEmbedSaveAtRef.current >= 10000) {
          lastEmbedSaveAtRef.current = now;
          saveProgress(pos, dur);
        }

        const creditsThreshold =
          creditsStartSecs !== null
            ? creditsStartSecs
            : playerSession?.mediaType === "tv" && dur > 600
            ? Math.max(dur - 60, dur * 0.92)
            : null;

        const nearCredits =
          autoSkipCredits &&
          creditsThreshold !== null &&
          pos >= creditsThreshold &&
          creditsThreshold > 30;
        const nearEnd = dur > 30 && dur - pos <= 15;
        const atVeryEnd = dur > 30 && dur - pos <= 2;

        if (
          settings?.autoplay_next_episode !== "false" &&
          nextEpisodeInfo &&
          !countdownCancelled
        ) {
          if (atVeryEnd) {
            setCountdownSecs(0);
          } else if (countdownSecs === null && (nearCredits || nearEnd)) {
            setCountdownSecs(5);
          }
        } else if (atVeryEnd && !nextEpisodeInfo) {
          setPlaybackFinished(true);
        }
      } else if (status === "paused" || status === "pause" || status === "seeked") {
        if (status === "paused" || status === "pause") {
          embedAutoplayPendingRef.current = false;
          setPlaying(false);
        }
        saveProgress(pos, dur);
      } else if (status === "completed" || status === "ended") {
        setPlaying(false);
        saveProgress(dur > 0 ? dur : pos, dur);
        if (
          settings?.autoplay_next_episode !== "false" &&
          nextEpisodeInfo &&
          !countdownCancelled
        ) {
          setCountdownSecs(0);
        } else if (!nextEpisodeInfo) {
          setPlaybackFinished(true);
        }
      }
    },
    [
      playerSession,
      segmentsLoaded,
      autoSkipIntro,
      introSkipped,
      isVidCore,
      introWindow,
      creditsStartSecs,
      autoSkipCredits,
      performSkipIntro,
      saveProgress,
      sendEmbedCommand,
      settings,
      nextEpisodeInfo,
      countdownCancelled,
      countdownSecs,
    ]
  );

  // Automatically start playback when embed iframe loads or switches to next episode
  useEffect(() => {
    if (!isEmbedSource || !embedUrl) {
      embedAutoplayPendingRef.current = false;
      setEmbedStreamStarted(false);
      return;
    }
    setPlaying(false);
    setEmbedStreamStarted(false);
    setHostCapabilities({
      providerHint: "native",
      qualities: [],
      currentQuality: -1,
      subtitles: [],
      currentSubtitle: -1,
      audioTracks: [],
      currentAudio: 0,
      hasHostSettings: false,
      hasHostCaptions: false,
    });
    embedAutoplayPendingRef.current = true;
    let attempts = 0;
    const kick = window.setTimeout(() => {
      if (embedAutoplayPendingRef.current) sendEmbedCommand("play");
    }, 350);
    const id = window.setInterval(() => {
      attempts += 1;
      if (!embedAutoplayPendingRef.current || attempts > 22) {
        window.clearInterval(id);
        return;
      }
      sendEmbedCommand("play");
    }, 900);
    return () => {
      window.clearTimeout(kick);
      window.clearInterval(id);
    };
  }, [isEmbedSource, embedUrl, sendEmbedCommand]);

  // Show quick server-switch prompt if active embed hasn't reported playback after 10 seconds
  useEffect(() => {
    setSlowStreamHint(false);
    if (!playerSession || !isEmbedSource || activeSourceIndex + 1 >= resolvedSources.length) {
      return;
    }
    const timer = window.setTimeout(() => {
      if (!playing) {
        setSlowStreamHint(true);
      }
    }, 10000);
    return () => window.clearTimeout(timer);
  }, [playerSession, isEmbedSource, activeSourceIndex, resolvedSources.length, playing]);

  // Sync Clean Netflix HUD CSS & zero-black-bar PiP / mobile mini-player fit inside embedded player frames
  useEffect(() => {
    if (!isEmbedSource) return;
    const isMini = isPipMode || isMobileMiniPlayer;
    const enableClean = (cleanEmbedHud || isMini) && embedStreamStarted;
    sendEmbedCommand("setCleanUI", enableClean ? 1 : 0);
    sendEmbedCommand("setPipFit", isMini ? 1 : 0);
    sendEmbedCommand("setFitCover", videoFit === "cover" ? 1 : 0);
    if (embedStreamStarted) {
      sendEmbedCommand("queryCapabilities");
    }
    if (enableClean || isMini) {
      const t = window.setTimeout(() => {
        if (enableClean) sendEmbedCommand("setCleanUI", 1);
        if (isMini) sendEmbedCommand("setPipFit", 1);
        sendEmbedCommand("queryCapabilities");
      }, 700);
      return () => window.clearTimeout(t);
    }
  }, [isEmbedSource, cleanEmbedHud, isPipMode, isMobileMiniPlayer, embedStreamStarted, videoFit, sendEmbedCommand]);

  // Listen for VidFast / VidSrc / VidLink / VidCore postMessage events
  useEffect(() => {
    if (!playerSession || !isEmbedSource) return;

    const onMessage = (event: MessageEvent) => {
      const payload = event.data;
      if (!payload) return;

      // 0a. Source capabilities reported by bridge inside embed iframes
      if (payload.type === "FREEFLIX_CAPABILITIES") {
        const qList: QualityOption[] = Array.isArray(payload.qualities)
          ? payload.qualities.map((q: { index: number; label: string; height?: number }) => ({
              index: Number(q.index),
              label: String(q.label || "Auto"),
              height: Number(q.height || 0),
            }))
          : [];
        const sList: TrackOption[] = Array.isArray(payload.subtitles)
          ? payload.subtitles.map((s: { index: number; label: string; lang?: string }) => ({
              index: Number(s.index),
              label: String(s.label || "Subtitles"),
              lang: String(s.lang || ""),
            }))
          : [];
        const aList: TrackOption[] = Array.isArray(payload.audioTracks)
          ? payload.audioTracks.map((a: { index: number; label: string; lang?: string }) => ({
              index: Number(a.index),
              label: String(a.label || "Audio"),
              lang: String(a.lang || ""),
            }))
          : [];

        const curQ = typeof payload.currentQuality === "number" ? payload.currentQuality : -1;
        const curS = typeof payload.currentSubtitle === "number" ? payload.currentSubtitle : -1;
        const curA = typeof payload.currentAudio === "number" ? payload.currentAudio : 0;

        setHostCapabilities({
          providerHint: String(payload.providerHint || "native"),
          qualities: qList,
          currentQuality: curQ,
          subtitles: sList,
          currentSubtitle: curS,
          audioTracks: aList,
          currentAudio: curA,
          hasHostSettings: Boolean(payload.hasHostSettings),
          hasHostCaptions: Boolean(payload.hasHostCaptions),
        });
        setSelectedQuality(curQ);
        setSelectedSubtitle(curS);
        setSelectedAudio(curA);
        return;
      }

      // 0. Universal WebView2 cross-frame <video> bridge events
      if (payload.type === "FREEFLIX_VIDEO_EVENT") {
        setBuffering(false);
        const pos = typeof payload.currentTime === "number" ? payload.currentTime : 0;
        const dur = typeof payload.duration === "number" ? payload.duration : 0;
        if (typeof payload.bufferedEnd === "number" && Number.isFinite(payload.bufferedEnd)) {
          setBufferedEnd(payload.bufferedEnd);
        }
        if (typeof payload.muted === "boolean") {
          setMuted(payload.muted);
        }
        if (typeof payload.volume === "number" && Number.isFinite(payload.volume)) {
          setVolume(payload.volume);
        }
        if (
          typeof payload.videoWidth === "number" &&
          typeof payload.videoHeight === "number" &&
          payload.videoWidth > 0 &&
          payload.videoHeight > 0
        ) {
          const nextRatio = payload.videoWidth / payload.videoHeight;
          if (Math.abs((videoAspectRef.current ?? 0) - nextRatio) > 0.02) {
            videoAspectRef.current = nextRatio;
            api.setPipAspectRatio(nextRatio).catch(() => {});
          }
        }
        if (pos > 0 || !payload.paused) {
          setEmbedStreamStarted(true);
        }
        if (
          (payload.event === "loadedmetadata" || payload.event === "durationchange") &&
          payload.paused
        ) {
          if (dur > 0) setDuration(dur);
          return;
        }
        const status = payload.ended
          ? "ended"
          : payload.paused
          ? "paused"
          : payload.event || "timeupdate";
        handleLivePlaybackUpdate(pos, dur, status);
        return;
      }

      // 1. VidCore events: "vidcore:play" | "vidcore:pause" | "vidcore:ended"
      const vidcoreName =
        typeof payload === "string"
          ? payload
          : typeof payload?.type === "string"
          ? payload.type
          : typeof payload?.event === "string"
          ? payload.event
          : null;

      if (vidcoreName && vidcoreName.startsWith("vidcore:")) {
        setBuffering(false);
        const pos = embedProgressRef.current.position;
        if (vidcoreName === "vidcore:play") {
          handleLivePlaybackUpdate(pos, 0, "playing");
        } else if (vidcoreName === "vidcore:pause") {
          handleLivePlaybackUpdate(pos, 0, "paused");
        } else if (vidcoreName === "vidcore:ended") {
          handleLivePlaybackUpdate(pos, pos, "ended");
        }
        return;
      }

      // 2. VidLink events: { type: "MEDIA_DATA", data: { [tmdbId]: { progress: { watched, duration }, show_progress } } }
      if (payload.type === "MEDIA_DATA" && payload.data) {
        const entry = payload.data[String(playerSession.tmdbId)];
        if (!entry) return;
        let watched = entry.progress?.watched ?? 0;
        let dur = entry.progress?.duration ?? 0;
        if (playerSession.mediaType === "tv" && entry.show_progress) {
          const epKey = `s${playerSession.season}e${playerSession.episode}`;
          const epProg = entry.show_progress[epKey]?.progress;
          if (epProg) {
            watched = epProg.watched ?? watched;
            dur = epProg.duration ?? dur;
          }
        }
        if (watched > 0) {
          handleLivePlaybackUpdate(watched, dur, "playing");
        }
        return;
      }

      // 3. VidFast & VidSrc events: { type: "PLAYER_EVENT", data: ... }
      if (payload.type === "PLAYER_EVENT" && payload.data) {
        const d = payload.data as {
          event?: string;
          currentTime?: number;
          duration?: number;
          player_status?: string;
          player_progress?: number;
          player_duration?: number;
        };

        const status = d.event || d.player_status || "timeupdate";
        const pos =
          typeof d.currentTime === "number"
            ? d.currentTime
            : typeof d.player_progress === "number"
            ? d.player_progress
            : embedProgressRef.current.position;
        const dur =
          typeof d.duration === "number"
            ? d.duration
            : typeof d.player_duration === "number"
            ? d.player_duration
            : embedProgressRef.current.duration;

        handleLivePlaybackUpdate(pos, dur, status);
      }
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [playerSession, isEmbedSource, handleLivePlaybackUpdate]);

  // Track elapsed playback time for VidCore (whose postMessage API reports play/pause/ended)
  useEffect(() => {
    if (!playerSession || !isVidCore || !playing) return;
    const id = window.setInterval(() => {
      embedProgressRef.current.position += playbackRate;
      setCurrentTime(embedProgressRef.current.position);
      const now = Date.now();
      if (now - lastEmbedSaveAtRef.current >= 10000) {
        lastEmbedSaveAtRef.current = now;
        saveProgress(embedProgressRef.current.position, 0);
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [playerSession, isVidCore, playing, playbackRate, saveProgress]);

  // 10-second periodic progress persistence (native video)
  useEffect(() => {
    if (!playerSession || isEmbedSource) return;
    const id = window.setInterval(() => {
      if (videoRef.current && !videoRef.current.paused) {
        saveProgress();
      }
    }, 10000);
    return () => window.clearInterval(id);
  }, [playerSession, isEmbedSource, saveProgress]);

  // Sync custom subtitle overlay + HLS chapter intro detection
  useEffect(() => {
    const video = videoRef.current;
    if (!video || isEmbedSource) return;

    const updateCue = () => {
      const tracks = video.textTracks;
      let text = "";
      const adjustedTime = video.currentTime - subtitleDelay;

      for (let i = 0; i < tracks.length; i++) {
        const track = tracks[i];
        if (track.kind === "chapters" && track.cues) {
          for (let c = 0; c < track.cues.length; c++) {
            const cue = track.cues[c] as VTTCue;
            if (/intro|opening|recap/i.test(cue.text)) {
              setIntroWindow({
                start: Math.max(1, cue.startTime),
                end: cue.endTime,
              });
              setIntroSourceLabel("Stream Chapters");
              break;
            }
          }
        }
        if (track.mode === "disabled") continue;
        if (track.cues) {
          for (let j = 0; j < track.cues.length; j++) {
            const cue = track.cues[j] as VTTCue;
            if (adjustedTime >= cue.startTime && adjustedTime <= cue.endTime) {
              text = cue.text;
              break;
            }
          }
        }
        if (text) break;
      }
      setActiveCueText(selectedSubtitle === -1 ? "" : text);
    };

    const interval = window.setInterval(updateCue, 150);
    return () => window.clearInterval(interval);
  }, [subtitleDelay, selectedSubtitle, isEmbedSource]);

  // Auto-next episode countdown timer
  useEffect(() => {
    if (countdownSecs === null) return;
    if (countdownSecs <= 0) {
      if (nextEpisodeInfo && playerSession) {
        saveProgress(duration);
        startPlayback({
          tmdbId: playerSession.tmdbId,
          mediaType: "tv",
          title: playerSession.title,
          season: nextEpisodeInfo.season,
          episode: nextEpisodeInfo.episode,
          episodeTitle: nextEpisodeInfo.title,
          posterPath: playerSession.posterPath,
          backdropPath: playerSession.backdropPath,
          resumePositionSecs: 0,
        });
      }
      return;
    }
    const timer = window.setTimeout(() => {
      setCountdownSecs((c) => (c !== null ? c - 1 : null));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [countdownSecs, nextEpisodeInfo, playerSession, saveProgress, duration, startPlayback]);

  // Auto-hide controls after 3.5s of inactivity whenever media is actively playing
  useEffect(() => {
    if (hideTimerRef.current) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    const shouldAutoHide =
      Boolean(playerSession) &&
      controlsVisible &&
      playing &&
      !openMenu &&
      !scrubPreview?.active &&
      !isPipMode &&
      !isMobileMiniPlayer &&
      (!isEmbedSource || embedStreamStarted);

    if (!shouldAutoHide) return;

    hideTimerRef.current = window.setTimeout(() => {
      setControlsVisible(false);
      hideTimerRef.current = null;
    }, 3500);

    return () => {
      if (hideTimerRef.current) {
        window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
      }
    };
  }, [
    playerSession,
    controlsVisible,
    playing,
    openMenu,
    scrubPreview?.active,
    isPipMode,
    isMobileMiniPlayer,
    isEmbedSource,
    embedStreamStarted,
    hudActivityNonce,
  ]);

  // Controls activity helpers
  const bumpControls = useCallback(() => {
    setControlsVisible(true);
    setHudActivityNonce((n) => n + 1);
  }, []);

  const handleContainerMouseMove = useCallback(() => {
    if (Date.now() - lastTouchAtRef.current < 1000) return;
    bumpControls();
  }, [bumpControls]);

  const toggleControlsVisibility = useCallback(() => {
    setControlsVisible((prev) => {
      if (prev) return false;
      lastHudShownAtRef.current = Date.now();
      setHudActivityNonce((n) => n + 1);
      return true;
    });
  }, []);

  const changeSpeed = useCallback(
    (rate: number) => {
      setPlaybackRate(rate);
      if (isEmbedSource) {
        sendEmbedCommand("rate", rate);
      } else if (videoRef.current) {
        videoRef.current.playbackRate = rate;
      }
      setOpenMenu(null);
    },
    [isEmbedSource, sendEmbedCommand]
  );

  const changeLanguage = useCallback(
    (langCode: string) => {
      setEmbedLang(langCode);
      setOpenMenu(null);
      saveSettings({ default_subtitle_lang: langCode }).catch(() => {});

      if (isEmbedSource) {
        seekTimestampRef.current = Math.max(
          seekTimestampRef.current,
          embedProgressRef.current.position,
          currentTime
        );
        setEmbedReloadKey((k) => k + 1);
      } else if (hlsRef.current) {
        if (langCode === "off") {
          setSelectedSubtitle(-1);
          hlsRef.current.subtitleTrack = -1;
        } else {
          const subIdx = subtitleTracks.findIndex((t) =>
            t.lang.toLowerCase().startsWith(langCode.toLowerCase())
          );
          if (subIdx >= 0) {
            setSelectedSubtitle(subIdx);
            hlsRef.current.subtitleTrack = subIdx;
          }
          const audIdx = audioTracks.findIndex((t) =>
            t.lang.toLowerCase().startsWith(langCode.toLowerCase())
          );
          if (audIdx >= 0) {
            setSelectedAudio(audIdx);
            hlsRef.current.audioTrack = audIdx;
          }
        }
      }
    },
    [isEmbedSource, saveSettings, subtitleTracks, audioTracks]
  );

  const togglePlay = useCallback(() => {
    if (isEmbedSource) {
      if (playing) embedAutoplayPendingRef.current = false;
      sendEmbedCommand(playing ? "pause" : "play");
      setPlaying((p) => !p);
      bumpControls();
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().catch(() => {});
    } else {
      video.pause();
      saveProgress();
    }
    bumpControls();
  }, [isEmbedSource, sendEmbedCommand, playing, bumpControls, saveProgress]);

  const seekBy = useCallback(
    (delta: number) => {
      if (isEmbedSource) {
        const cur = embedProgressRef.current.position || currentTime;
        const maxDur = embedProgressRef.current.duration || duration || Infinity;
        const next = Math.max(0, Math.min(maxDur, cur + delta));
        embedProgressRef.current.position = next;
        setCurrentTime(next);
        sendEmbedCommand(delta >= 0 ? `seek+${delta}` : `seek${delta}`);
        bumpControls();
        return;
      }
      const video = videoRef.current;
      if (!video) return;
      const next = Math.max(
        0,
        Math.min(video.duration || Infinity, video.currentTime + delta)
      );
      video.currentTime = next;
      setCurrentTime(next);
      bumpControls();
    },
    [isEmbedSource, currentTime, duration, sendEmbedCommand, bumpControls]
  );

  const seekToAndPlay = useCallback(
    (targetSecs: number) => {
      const maxDur = duration > 0 ? duration : Infinity;
      const clamped = Math.max(0, Math.min(maxDur, targetSecs));
      if (isEmbedSource) {
        embedProgressRef.current.position = clamped;
        setCurrentTime(clamped);
        sendEmbedCommand(`seek${Math.floor(clamped)}`);
        sendEmbedCommand("play");
        setPlaying(true);
      } else if (videoRef.current) {
        videoRef.current.currentTime = clamped;
        setCurrentTime(clamped);
        videoRef.current.play().catch(() => {});
        setPlaying(true);
      }
      bumpControls();
    },
    [duration, isEmbedSource, sendEmbedCommand, bumpControls]
  );

  const toggleMute = useCallback(() => {
    if (isEmbedSource) {
      sendEmbedCommand(muted ? "unmute" : "mute");
      setMuted((m) => !m);
      bumpControls();
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setMuted(video.muted);
    bumpControls();
  }, [isEmbedSource, sendEmbedCommand, muted, bumpControls]);

  const toggleFullscreen = useCallback(() => {
    if (isAndroid || isPhoneLayout) {
      if (isPortraitViewport) {
        enterAndroidFullscreenLandscape();
        setIsFullscreen(true);
      } else {
        enterAndroidPortraitPlayer();
        setIsFullscreen(false);
      }
      bumpControls();
      return;
    }
    const el = containerRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      el.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }, [isAndroid, isPhoneLayout, isPortraitViewport, bumpControls]);

  const enterMobileMiniPlayer = useCallback(() => {
    setOpenMenu(null);
    setIsMobileMiniPlayer(true);
    setIsFullscreen(false);
    if (isAndroid) {
      exitAndroidFullscreenToBrowse();
    }
  }, [isAndroid, setIsMobileMiniPlayer]);

  const expandFromMobileMini = useCallback(() => {
    setIsMobileMiniPlayer(false);
    if (isAndroid) {
      enterAndroidFullscreenLandscape();
      setIsFullscreen(true);
    }
    bumpControls();
  }, [isAndroid, setIsMobileMiniPlayer, bumpControls]);

  const triggerOsPip = useCallback(() => {
    setOpenMenu(null);
    enterMobilePipMode(videoAspectRef.current, videoRef.current).catch(() => {});
  }, []);

  const togglePiP = useCallback(() => {
    if (isAndroid || isPhoneLayout) {
      if (isMobileMiniPlayer) {
        expandFromMobileMini();
      } else {
        enterMobileMiniPlayer();
      }
      return;
    }
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
    api
      .setPipMode(!isPipMode, !isPipMode ? videoAspectRef.current : undefined)
      .catch(() => {});
  }, [
    isAndroid,
    isPhoneLayout,
    isMobileMiniPlayer,
    enterMobileMiniPlayer,
    expandFromMobileMini,
    isPipMode,
  ]);

  const handleExit = useCallback(() => {
    saveProgress();
    useAppStore.getState().scheduleAutoSync(50, true);
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
    exitAndroidPlayerMode();
    closePlayer();
  }, [saveProgress, closePlayer]);

  useEffect(() => {
    const onFsChange = () => {
      if (!isAndroid) {
        setIsFullscreen(Boolean(document.fullscreenElement));
      }
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, [isAndroid]);

  // Keyboard shortcuts (works in top window AND when focus is inside PrimeWire/host iframes)
  useEffect(() => {
    if (!playerSession) return;
    const speeds = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
    const handleShortcutKey = (key: string, prevent?: () => void) => {
      if (key === " " || key === "Spacebar" || key.toLowerCase() === "k") {
        prevent?.();
        togglePlay();
      } else if (key === "ArrowLeft") {
        prevent?.();
        seekBy(-10);
      } else if (key === "ArrowRight") {
        prevent?.();
        seekBy(10);
      } else if (!isEmbedSource && key === "ArrowUp") {
        prevent?.();
        const video = videoRef.current;
        if (video) {
          const next = Math.min(1, video.volume + 0.1);
          video.volume = next;
          video.muted = false;
          setVolume(next);
          setMuted(false);
          bumpControls();
        }
      } else if (!isEmbedSource && key === "ArrowDown") {
        prevent?.();
        const video = videoRef.current;
        if (video) {
          const next = Math.max(0, video.volume - 0.1);
          video.volume = next;
          setVolume(next);
          bumpControls();
        }
      } else if (key === ">" || key === ".") {
        prevent?.();
        const idx = speeds.findIndex((s) => s >= playbackRate);
        const next = speeds[Math.min(speeds.length - 1, idx + 1)] ?? 2;
        changeSpeed(next);
      } else if (key === "<" || key === ",") {
        prevent?.();
        const idx = speeds.findIndex((s) => s >= playbackRate);
        const prev = speeds[Math.max(0, idx - 1)] ?? 0.5;
        changeSpeed(prev);
      } else if (key.toLowerCase() === "f") {
        prevent?.();
        toggleFullscreen();
      } else if (key.toLowerCase() === "m") {
        prevent?.();
        toggleMute();
      } else if (key.toLowerCase() === "c") {
        prevent?.();
        if (activeSubtitles.length > 0) {
          const nextSub = selectedSubtitle === -1 ? activeSubtitles[0].index : -1;
          setSelectedSubtitle(nextSub);
          if (isEmbedSource) {
            sendEmbedCommand("setSubtitle", nextSub);
          } else if (hlsRef.current) {
            hlsRef.current.subtitleTrack = nextSub;
          } else if (videoRef.current) {
            const textTracks = videoRef.current.textTracks;
            for (let i = 0; i < textTracks.length; i++) {
              textTracks[i].mode = i === nextSub ? "showing" : "disabled";
            }
          }
        }
      } else if (key === "Escape") {
        prevent?.();
        if (openMenu) {
          setOpenMenu(null);
        } else if (isPipMode) {
          api.setPipMode(false).catch(() => {});
        } else {
          handleExit();
        }
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && (e.key.toLowerCase() === "z" || e.code === "KeyZ")) {
        e.preventDefault();
        togglePiP();
        return;
      }
      handleShortcutKey(e.key, () => e.preventDefault());
    };
    const onFrameKeyMessage = (e: MessageEvent) => {
      if (e.data?.type === "FREEFLIX_PIP_SHORTCUT") {
        togglePiP();
        return;
      }
      if (e.data?.type === "FREEFLIX_KEY_EVENT" && typeof e.data.key === "string") {
        handleShortcutKey(e.data.key);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("message", onFrameKeyMessage);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("message", onFrameKeyMessage);
    };
  }, [
    playerSession,
    isEmbedSource,
    isPrimeWire,
    isVidSrc,
    togglePlay,
    seekBy,
    toggleFullscreen,
    toggleMute,
    togglePiP,
    isPipMode,
    handleExit,
    bumpControls,
    subtitleTracks,
    selectedSubtitle,
    openMenu,
    playbackRate,
    changeSpeed,
  ]);

  const progressPct = useMemo(
    () => (duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0),
    [currentTime, duration]
  );

  const bufferedPct = useMemo(
    () => (duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0),
    [bufferedEnd, duration]
  );

  const effectiveCreditsStart =
    creditsStartSecs !== null
      ? creditsStartSecs
      : playerSession?.mediaType === "tv" && duration > 600
      ? Math.max(duration - 60, duration * 0.92)
      : null;

  const showManualSkipIntro =
    playerSession?.mediaType === "tv" &&
    segmentsLoaded &&
    introWindow !== null &&
    duration > 0 &&
    (!isEmbedSource || embedStreamStarted) &&
    !introSkipped &&
    currentTime >= introWindow.start &&
    currentTime < introWindow.end - 2;

  const showSkipCredits =
    playerSession?.mediaType === "tv" &&
    Boolean(nextEpisodeInfo) &&
    effectiveCreditsStart !== null &&
    currentTime >= effectiveCreditsStart - 5 &&
    countdownSecs === null;

  const inMiniBar = isMobileMiniPlayer && !isPipMode;

  useEffect(() => {
    return () => {
      const g = gestureRef.current;
      if (g.longPressTimer) window.clearTimeout(g.longPressTimer);
      if (g.singleTapTimer) window.clearTimeout(g.singleTapTimer);
      if (g.pulseResetTimer) window.clearTimeout(g.pulseResetTimer);
      if (g.meterFadeTimer) window.clearTimeout(g.meterFadeTimer);
      if (g.meterClearTimer) window.clearTimeout(g.meterClearTimer);
    };
  }, []);

  const scheduleMeterHide = useCallback(() => {
    const g = gestureRef.current;
    if (g.meterFadeTimer) window.clearTimeout(g.meterFadeTimer);
    if (g.meterClearTimer) window.clearTimeout(g.meterClearTimer);
    g.meterFadeTimer = window.setTimeout(() => {
      setHudMeter((m) => (m ? { ...m, visible: false } : null));
      g.meterClearTimer = window.setTimeout(() => {
        setHudMeter(null);
      }, 280);
    }, 520);
  }, []);

  const handleStagePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === "touch") {
        lastTouchAtRef.current = Date.now();
      }
      if (!e.isPrimary || inMiniBar || isPipMode) return;
      if (openMenu) return;
      const g = gestureRef.current;
      if (g.longPressTimer) window.clearTimeout(g.longPressTimer);

      const rect = e.currentTarget.getBoundingClientRect();
      const startRatio = (e.clientX - rect.left) / Math.max(rect.width, 1);
      const baseTime = isEmbedSource
        ? embedProgressRef.current.position || currentTime
        : videoRef.current?.currentTime ?? currentTime;

      g.pointerId = e.pointerId;
      g.startX = e.clientX;
      g.startY = e.clientY;
      g.startRatio = startRatio;
      g.stageHeight = Math.max(rect.height, 180);
      g.baseTime = baseTime;
      g.moved = false;
      g.mode = "none";
      g.verticalKind = startRatio < 0.5 ? "brightness" : "volume";
      g.longPressTriggered = false;
      latestScrubTimeRef.current = baseTime;

      g.longPressTimer = window.setTimeout(() => {
        if (g.mode === "vertical") return;
        g.mode = "scrub";
        g.longPressTriggered = true;
        if (g.singleTapTimer) {
          window.clearTimeout(g.singleTapTimer);
          g.singleTapTimer = null;
        }
        try {
          navigator.vibrate?.(16);
        } catch {
          // Ignore unsupported vibrate
        }
        latestScrubTimeRef.current = g.baseTime;
        setScrubPreview({
          active: true,
          baseTime: g.baseTime,
          previewTime: g.baseTime,
          deltaSecs: 0,
        });
      }, 2500);
    },
    [inMiniBar, isPipMode, openMenu, isEmbedSource, currentTime]
  );

  const handleStagePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const g = gestureRef.current;
      if (g.pointerId !== e.pointerId) return;
      const dx = e.clientX - g.startX;
      const dy = e.clientY - g.startY;

      if (g.mode === "none" && !g.longPressTriggered) {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx) * 1.15) {
          g.mode = "vertical";
          g.moved = true;
          if (g.longPressTimer) {
            window.clearTimeout(g.longPressTimer);
            g.longPressTimer = null;
          }
          if (g.meterFadeTimer) window.clearTimeout(g.meterFadeTimer);
          if (g.meterClearTimer) window.clearTimeout(g.meterClearTimer);

          const startVal =
            g.verticalKind === "brightness"
              ? getAndroidScreenBrightness() ?? screenBrightness
              : hasNativeMediaVolume()
              ? getAndroidMediaVolume() ?? volume
              : muted
              ? 0
              : volume;
          g.verticalStartVal = startVal;
          setHudMeter({
            kind: g.verticalKind || "volume",
            value: startVal,
            visible: true,
          });
        } else if (Math.hypot(dx, dy) > 16) {
          g.moved = true;
          if (g.longPressTimer) {
            window.clearTimeout(g.longPressTimer);
            g.longPressTimer = null;
          }
          return;
        } else {
          return;
        }
      }

      if (g.mode === "vertical" && g.verticalKind) {
        const span = Math.max(g.stageHeight * 0.72, 160);
        const minVal = g.verticalKind === "brightness" ? 0.02 : 0;
        const nextVal = Math.max(
          minVal,
          Math.min(1, g.verticalStartVal + -dy / span)
        );
        if (g.verticalKind === "brightness") {
          if (hasNativeScreenBrightness()) {
            setAndroidScreenBrightness(nextVal);
          } else {
            const fallbackDim = Math.max(0.2, nextVal);
            setScreenBrightness(fallbackDim);
          }
        } else {
          if (hasNativeMediaVolume()) {
            setAndroidMediaVolume(nextVal);
          }
          if (isEmbedSource) {
            sendEmbedCommand("volume", nextVal);
          } else if (videoRef.current) {
            videoRef.current.volume = hasNativeMediaVolume() ? 1 : nextVal;
            videoRef.current.muted = nextVal <= 0.005;
          }
          setVolume(nextVal);
          setMuted(nextVal <= 0.005);
        }
        setHudMeter({
          kind: g.verticalKind,
          value: nextVal,
          visible: true,
        });
        return;
      }

      if (!g.longPressTriggered) return;

      const rect = e.currentTarget.getBoundingClientRect();
      const spanSecs = duration > 0 ? Math.min(Math.max(duration * 0.45, 90), 240) : 120;
      const delta = Math.round((dx / Math.max(rect.width, 220)) * spanSecs);
      const maxT = duration > 0 ? duration : g.baseTime + 300;
      const previewTime = Math.max(0, Math.min(maxT, g.baseTime + delta));
      latestScrubTimeRef.current = previewTime;
      setScrubPreview({
        active: true,
        baseTime: g.baseTime,
        previewTime,
        deltaSecs: Math.round(previewTime - g.baseTime),
      });
    },
    [duration, isEmbedSource, muted, screenBrightness, sendEmbedCommand, volume]
  );

  const handleStagePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const g = gestureRef.current;
      if (g.longPressTimer) {
        window.clearTimeout(g.longPressTimer);
        g.longPressTimer = null;
      }
      if (g.pointerId === e.pointerId) {
        g.pointerId = null;
      }

      if (g.mode === "vertical") {
        g.mode = "none";
        scheduleMeterHide();
        return;
      }

      if (g.longPressTriggered) {
        g.mode = "none";
        g.longPressTriggered = false;
        const targetTime = latestScrubTimeRef.current;
        setScrubPreview(null);
        seekToAndPlay(targetTime);
        return;
      }

      if (g.moved) return;

      if (openMenu) {
        setOpenMenu(null);
        return;
      }

      const rect = e.currentTarget.getBoundingClientRect();
      const ratio = (e.clientX - rect.left) / Math.max(rect.width, 1);

      // Center tap: immediately show/hide controls (never pauses/plays playback)
      if (ratio >= 0.34 && ratio <= 0.66) {
        if (g.singleTapTimer) {
          window.clearTimeout(g.singleTapTimer);
          g.singleTapTimer = null;
        }
        g.lastTapSide = null;
        toggleControlsVisibility();
        return;
      }

      // Left / Right side: double-tap +/-5s with smooth animation, single-tap shows/hides controls
      const side: "left" | "right" = ratio < 0.34 ? "left" : "right";
      const now = Date.now();

      if (g.lastTapSide === side && now - g.lastTapAt < 270) {
        if (g.singleTapTimer) {
          window.clearTimeout(g.singleTapTimer);
          g.singleTapTimer = null;
        }
        g.lastTapAt = now;
        const delta = side === "left" ? -5 : 5;
        g.accumulatedSecs += delta;
        seekBy(delta);
        setSeekPulse({
          side,
          totalSecs: Math.abs(g.accumulatedSecs),
          key: now,
        });
        if (g.pulseResetTimer) window.clearTimeout(g.pulseResetTimer);
        g.pulseResetTimer = window.setTimeout(() => {
          g.accumulatedSecs = 0;
          setSeekPulse(null);
        }, 640);
        return;
      }

      g.lastTapSide = side;
      g.lastTapAt = now;
      g.accumulatedSecs = 0;
      if (g.singleTapTimer) window.clearTimeout(g.singleTapTimer);
      g.singleTapTimer = window.setTimeout(() => {
        g.singleTapTimer = null;
        toggleControlsVisibility();
      }, 220);
    },
    [openMenu, scheduleMeterHide, seekToAndPlay, seekBy, toggleControlsVisibility]
  );

  const handleStagePointerCancel = useCallback(() => {
    const g = gestureRef.current;
    if (g.longPressTimer) {
      window.clearTimeout(g.longPressTimer);
      g.longPressTimer = null;
    }
    g.pointerId = null;
    if (g.mode === "vertical") {
      g.mode = "none";
      scheduleMeterHide();
    }
    if (g.longPressTriggered) {
      g.mode = "none";
      g.longPressTriggered = false;
      setScrubPreview(null);
    }
  }, [scheduleMeterHide]);

  if (!playerSession) return null;

  const subtitleClass =
    subtitleSize === "sm"
      ? "text-sm sm:text-base"
      : subtitleSize === "lg"
      ? "text-xl sm:text-2xl"
      : "text-base sm:text-xl";

  const useNetflixHud = !isEmbedSource || (cleanEmbedHud && embedStreamStarted);

  return (
    <div
      ref={containerRef}
      onTouchStartCapture={() => {
        lastTouchAtRef.current = Date.now();
      }}
      onMouseMove={inMiniBar ? undefined : handleContainerMouseMove}
      className={
        inMiniBar
          ? "fixed z-45 left-2.5 right-2.5 sm:left-auto sm:right-4 sm:w-[360px] bottom-[calc(4.15rem+env(safe-area-inset-bottom,0px))] md:bottom-4 h-[74px] rounded-2xl bg-[#141414]/96 backdrop-blur-xl border border-white/15 shadow-2xl flex flex-row items-center overflow-hidden select-none"
          : `fixed inset-0 z-50 bg-black flex flex-col select-none ${
              controlsVisible || !useNetflixHud || showPortraitCompanion
                ? "cursor-default"
                : "cursor-none"
            }`
      }
    >
      {/* Main Viewport Area (docked thumbnail in mobile mini-player, sticky 16:9 in portrait, edge-to-edge in landscape/desktop) */}
      <div
        className={
          inMiniBar
            ? "relative w-[132px] h-full bg-black shrink-0 overflow-hidden"
            : showPortraitCompanion
            ? "relative w-full aspect-video bg-black shrink-0"
            : `relative flex-1 min-h-0 w-full flex items-center justify-center bg-black overflow-hidden ${
                isPipMode ? "group" : ""
              }`
        }
      >
      {/* Top Header: Clean, minimal auto-fading overlay */}
      {!isPipMode && !inMiniBar && (!isEmbedSource || cleanEmbedHud || !embedStreamStarted || controlsVisible || openMenu) && (
      <div
        className={`absolute top-0 inset-x-0 z-20 p-2.5 sm:p-5 bg-gradient-to-b from-black/85 via-black/35 to-transparent transition-opacity duration-300 flex items-center justify-between gap-2 sm:gap-4 pointer-events-none ${
          controlsVisible || !playing || openMenu || (isEmbedSource && !embedStreamStarted)
            ? "opacity-100"
            : "opacity-0"
        }`}
      >
        <div className="flex items-center gap-2 sm:gap-3 min-w-0 pointer-events-auto">
          <button
            onClick={handleExit}
            className="p-2 rounded-full bg-white/10 hover:bg-white/20 border border-white/15 text-white transition-colors cursor-pointer shrink-0"
            title={isTouchUi ? "Close Player" : "Exit Player (Esc)"}
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-bold text-white truncate drop-shadow">
              {playerSession.title}
            </h2>
            <div className="flex items-center gap-2 text-[11px] text-[#D4D4D4] truncate drop-shadow">
              {playerSession.mediaType === "tv" && (
                <span>
                  S{playerSession.season} • E{playerSession.episode}
                  {playerSession.episodeTitle ? ` — ${playerSession.episodeTitle}` : ""}
                </span>
              )}
              {isEmbedSource && !embedStreamStarted && activeSource && (
                <span className="text-[#A3A3A3]">
                  • {activeSource.providerName}
                  {useIspTunnel ? " (DoH)" : ""}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Seamless top-right Mini-Player bubble on mobile & Host UI toggle */}
        <div className="flex items-center gap-1.5 pointer-events-auto shrink-0">
          {isEmbedSource && !cleanEmbedHud && embedStreamStarted && (
            <button
              onClick={() => setCleanEmbedHud(true)}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 text-xs font-semibold cursor-pointer"
              title="Back to FreeFlix Player HUD"
            >
              <Monitor className="w-3.5 h-3.5" />
              <span>FreeFlix HUD</span>
            </button>
          )}
          {isMobileShell && (
            <button
              onClick={enterMobileMiniPlayer}
              aria-label="Mini-Player"
              className="w-8 h-8 rounded-full bg-black/45 hover:bg-black/65 backdrop-blur-md border border-white/15 flex items-center justify-center text-white/90 active:scale-95 transition-all cursor-pointer"
            >
              <PictureInPicture2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
      )}

      {/* Video / Embed Stage */}
      <div className="relative w-full h-full flex items-center justify-center bg-black overflow-hidden">
      <div
        className={
          scrubPreview?.active
            ? "w-full h-full flex items-center justify-center bg-black overflow-hidden scale-[1.04] rounded-xl ring-1 ring-white/25 shadow-2xl transition-transform duration-200 ease-out"
            : "w-full h-full flex items-center justify-center bg-black"
        }
      >
      {isEmbedSource && embedUrl ? (
        <iframe
          key={`${embedUrl}-${embedReloadKey}`}
          ref={iframeRef}
          src={embedUrl}
          title={playerSession.title}
          allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
          allowFullScreen
          referrerPolicy={
            useIspTunnel && !hasNativeIspBypass()
              ? "no-referrer-when-downgrade"
              : isVidCore
              ? "no-referrer"
              : "origin"
          }
          onLoad={() => {
            setBuffering(false);
            if (embedAutoplayPendingRef.current) {
              window.setTimeout(() => sendEmbedCommand("play"), 350);
            }
          }}
          className="w-full h-full border-0 bg-black"
        />
      ) : !isEmbedSource ? (
        <video
          ref={videoRef}
          onClick={toggleControlsVisibility}
          onDoubleClick={toggleFullscreen}
          onPlay={() => {
            setPlaying(true);
            setPlaybackFinished(false);
          }}
          onPause={() => {
            setPlaying(false);
            saveProgress();
          }}
          onWaiting={() => setBuffering(true)}
          onPlaying={() => setBuffering(false)}
          onCanPlay={() => setBuffering(false)}
          onTimeUpdate={() => {
            const v = videoRef.current;
            if (!v) return;
            setCurrentTime(v.currentTime);
            if (v.buffered.length > 0) {
              setBufferedEnd(v.buffered.end(v.buffered.length - 1));
            }

            if (
              playerSession.mediaType === "tv" &&
              segmentsLoaded &&
              introWindow !== null &&
              autoSkipIntro &&
              !introSkipped &&
              v.currentTime >= Math.max(1, introWindow.start) &&
              v.currentTime < introWindow.end - 3
            ) {
              performSkipIntro(introWindow.end);
            }

            const autoplayEnabled = settings?.autoplay_next_episode !== "false";
            const creditsThreshold =
              creditsStartSecs !== null
                ? creditsStartSecs
                : playerSession.mediaType === "tv" && v.duration > 600
                ? Math.max(v.duration - 60, v.duration * 0.92)
                : null;
            const nearCredits =
              autoSkipCredits &&
              creditsThreshold !== null &&
              v.currentTime >= creditsThreshold &&
              creditsThreshold > 30;
            const nearEnd = v.duration > 30 && v.duration - v.currentTime <= 15;
            const atVeryEnd = v.duration > 30 && v.duration - v.currentTime <= 2;

            if (autoplayEnabled && nextEpisodeInfo && !countdownCancelled) {
              if (atVeryEnd) {
                setCountdownSecs(0);
              } else if (countdownSecs === null && (nearCredits || nearEnd)) {
                setCountdownSecs(5);
              }
            } else if (atVeryEnd && !nextEpisodeInfo) {
              setPlaybackFinished(true);
            }
          }}
          onLoadedMetadata={() => {
            const v = videoRef.current;
            if (v && v.videoWidth > 0 && v.videoHeight > 0) {
              const nextRatio = v.videoWidth / v.videoHeight;
              if (Math.abs((videoAspectRef.current ?? 0) - nextRatio) > 0.02) {
                videoAspectRef.current = nextRatio;
                api.setPipAspectRatio(nextRatio).catch(() => {});
              }
            }
          }}
          onDurationChange={() => {
            const v = videoRef.current;
            if (v && Number.isFinite(v.duration)) {
              setDuration(v.duration);
            }
            if (v && v.videoWidth > 0 && v.videoHeight > 0) {
              const nextRatio = v.videoWidth / v.videoHeight;
              if (Math.abs((videoAspectRef.current ?? 0) - nextRatio) > 0.02) {
                videoAspectRef.current = nextRatio;
                api.setPipAspectRatio(nextRatio).catch(() => {});
              }
            }
          }}
          onEnded={() => {
            saveProgress(duration);
            if (
              settings?.autoplay_next_episode !== "false" &&
              nextEpisodeInfo &&
              !countdownCancelled
            ) {
              setCountdownSecs(0);
            } else if (!nextEpisodeInfo) {
              setPlaybackFinished(true);
            }
          }}
          crossOrigin="anonymous"
          className={`w-full h-full bg-black pointer-events-none ${
            videoFit === "cover" ? "object-cover" : "object-contain"
          }`}
        >
          {activeSource?.subtitles.map((sub, i) => (
            <track
              key={sub.url}
              kind="subtitles"
              src={sub.proxiedUrl}
              srcLang={sub.lang}
              label={sub.label}
              default={i === 0 && settings?.default_subtitle_lang !== "off"}
            />
          ))}
        </video>
      ) : null}
      </div>

      {/* Desktop / Non-native software brightness fallback dim layer */}
      {!hasNativeScreenBrightness() && screenBrightness < 0.99 && !inMiniBar && (
        <div
          className="pointer-events-none absolute inset-0 bg-black z-10 transition-opacity duration-150"
          style={{ opacity: Math.max(0, Math.min(0.8, 1 - screenBrightness)) }}
        />
      )}

      {/* Tap-to-expand overlay over docked mobile mini-player video thumbnail */}
      {inMiniBar && (
        <div
          onClick={expandFromMobileMini}
          aria-label="Expand Mini-Player"
          className="absolute inset-0 z-20 cursor-pointer"
        />
      )}

      {/* Unified Touch & Click Gesture Surface (single tap toggles HUD, double-tap +/-5s sides, vertical swipe brightness/volume, 2.5s hold to scrub) */}
      {!isPipMode &&
        !inMiniBar &&
        !streamError &&
        !playbackFinished &&
        (!isEmbedSource || (cleanEmbedHud && embedStreamStarted)) && (
          <div
            onPointerDown={handleStagePointerDown}
            onPointerMove={handleStagePointerMove}
            onPointerUp={handleStagePointerUp}
            onPointerCancel={handleStagePointerCancel}
            className="absolute inset-0 z-10 cursor-pointer touch-none"
          />
        )}

      {/* Subtle Smooth Vertical Swipe Bar for Brightness (Left) & Volume (Right) */}
      {hudMeter && !inMiniBar && !isPipMode && (
        <div
          className={`pointer-events-none absolute top-1/2 -translate-y-1/2 z-30 flex flex-col items-center gap-2 px-2.5 py-3 rounded-2xl bg-black/65 backdrop-blur-xl border border-white/15 shadow-2xl transition-all duration-250 ease-out animate-hud-pop ${
            hudMeter.kind === "brightness" ? "left-4 sm:left-8" : "right-4 sm:right-8"
          } ${hudMeter.visible ? "opacity-100 scale-100" : "opacity-0 scale-95"}`}
        >
          {hudMeter.kind === "brightness" ? (
            <Sun className="w-4 h-4 text-amber-300 shrink-0" />
          ) : hudMeter.value <= 0.01 ? (
            <VolumeX className="w-4 h-4 text-[#D4D4D4] shrink-0" />
          ) : hudMeter.value < 0.5 ? (
            <Volume1 className="w-4 h-4 text-white shrink-0" />
          ) : (
            <Volume2 className="w-4 h-4 text-white shrink-0" />
          )}
          <div className="relative w-1.5 h-[96px] rounded-full bg-white/20 overflow-hidden">
            <div
              className={`absolute bottom-0 inset-x-0 rounded-full transition-all duration-75 ease-out ${
                hudMeter.kind === "brightness" ? "bg-amber-300" : "bg-white"
              }`}
              style={{ height: `${Math.round(hudMeter.value * 96)}px` }}
            />
          </div>
          <span className="text-[10px] font-mono font-bold text-white/90 tabular-nums">
            {Math.round(hudMeter.value * 100)}%
          </span>
        </div>
      )}

      {/* Smooth Double-Tap +/-5s Animated Feedback */}
      {seekPulse && !inMiniBar && !isPipMode && (
        <div
          key={seekPulse.key}
          className={`pointer-events-none absolute inset-y-0 w-[44%] z-20 flex items-center justify-center animate-seek-feedback ${
            seekPulse.side === "left"
              ? "left-0 rounded-r-[100%] bg-gradient-to-r from-white/18 via-white/10 to-transparent"
              : "right-0 rounded-l-[100%] bg-gradient-to-l from-white/18 via-white/10 to-transparent"
          }`}
        >
          <div className="flex flex-col items-center gap-1 text-white drop-shadow-xl">
            {seekPulse.side === "left" ? (
              <ChevronsLeft className="w-8 h-8" />
            ) : (
              <ChevronsRight className="w-8 h-8" />
            )}
            <span className="text-xs font-bold tracking-wide">
              {seekPulse.side === "left" ? `-${seekPulse.totalSecs}s` : `+${seekPulse.totalSecs}s`}
            </span>
          </div>
        </div>
      )}

      {/* 2.5s Hold-to-Scrub Subtle Floating Preview Pill */}
      {scrubPreview?.active && !inMiniBar && !isPipMode && (
        <div className="pointer-events-none absolute top-5 left-1/2 -translate-x-1/2 z-30 flex flex-col items-center gap-1.5 px-4 py-2 rounded-2xl bg-black/80 backdrop-blur-xl border border-white/20 shadow-2xl min-w-[180px]">
          <div className="flex items-center gap-2 text-xs font-mono font-bold text-white tabular-nums">
            <span>{formatTime(scrubPreview.previewTime)}</span>
            <span
              className={
                scrubPreview.deltaSecs >= 0 ? "text-[#46D369]" : "text-[#F40612]"
              }
            >
              ({scrubPreview.deltaSecs >= 0 ? `+${scrubPreview.deltaSecs}s` : `${scrubPreview.deltaSecs}s`})
            </span>
            {duration > 0 && (
              <span className="text-[#A3A3A3] font-normal">/ {formatTime(duration)}</span>
            )}
          </div>
          {duration > 0 && (
            <div className="w-full h-1 rounded-full bg-white/20 overflow-hidden">
              <div
                className="h-full bg-[#E50914]"
                style={{
                  width: `${Math.min(100, (scrubPreview.previewTime / duration) * 100)}%`,
                }}
              />
            </div>
          )}
          <span className="text-[10px] text-[#A3A3A3] font-medium">
            Drag to scrub • Release to play
          </span>
        </div>
      )}

      {/* Subtle restore-controls pill when Host UI is active during playback */}
      {!isPipMode && !inMiniBar && isEmbedSource && !cleanEmbedHud && embedStreamStarted && !controlsVisible && playing && !openMenu && (
        <button
          onClick={bumpControls}
          aria-label="Show player controls"
          className="absolute top-3 right-3 z-30 px-2.5 py-1 rounded-full bg-black/60 hover:bg-black/80 backdrop-blur-md border border-white/15 text-[11px] font-semibold text-white/90 cursor-pointer"
        >
          Controls
        </button>
      )}

      {/* Clean Center Play/Pause Button on Mobile HUD */}
      {isPhoneLayout &&
        !isPipMode &&
        !inMiniBar &&
        useNetflixHud &&
        !playbackFinished &&
        !resolvingStream &&
        !scrubPreview?.active &&
        (controlsVisible || !playing) && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              if (Date.now() - lastHudShownAtRef.current < 380) return;
              togglePlay();
            }}
            aria-label={playing ? "Pause" : "Play"}
            className="absolute inset-0 m-auto z-20 w-14 h-14 rounded-full bg-black/75 border border-white/25 backdrop-blur-md flex items-center justify-center text-white shadow-2xl cursor-pointer active:scale-95 transition-transform"
          >
            {playing ? (
              <Pause className="w-7 h-7" />
            ) : (
              <Play className="w-7 h-7 fill-white ml-0.5" />
            )}
          </button>
        )}

      {/* Post-Play Suggested Watches Button near end of Movie or Series Finale */}
      {!isPipMode &&
        !inMiniBar &&
        !playbackFinished &&
        !nextEpisodeInfo &&
        duration > 60 &&
        duration - currentTime <= 45 &&
        suggestedWatches.length > 0 && (
          <button
            onClick={() => setPlaybackFinished(true)}
            className="absolute bottom-20 sm:bottom-24 right-4 sm:right-8 z-30 flex items-center gap-2 px-4 py-2 rounded-lg bg-[#FFFFFF] text-[#0B0B0B] font-bold text-xs sm:text-sm shadow-2xl cursor-pointer hover:bg-[#E5E5E5]"
          >
            <Sparkles className="w-4 h-4 text-[#E50914]" />
            <span>Suggested Watches</span>
          </button>
        )}

      {/* Post-Play Suggested Watches Overlay when Movie or Series Ends */}
      {!isPipMode && !inMiniBar && !showPortraitCompanion && playbackFinished && !nextEpisodeInfo && (
        <PostPlayOverlay
          title={playerSession.title}
          mediaType={playerSession.mediaType}
          suggestions={suggestedWatches}
          onPlaySuggested={(item) => {
            setPlaybackFinished(false);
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
          onOpenDetails={(item) => {
            handleExit();
            openDetails(item.id, item.mediaType);
          }}
          onReplay={() => {
            setPlaybackFinished(false);
            if (isEmbedSource) {
              sendEmbedCommand("seek0");
              sendEmbedCommand("play");
            } else if (videoRef.current) {
              videoRef.current.currentTime = 0;
              videoRef.current.play().catch(() => {});
            }
          }}
          onExit={handleExit}
        />
      )}

      {/* In-Player Season & Episode Selector Drawer (TV Shows) */}
      {!isPipMode && !inMiniBar && playerSession.mediaType === "tv" && openMenu === "episodes" && (
        <div
          className={
            showPortraitCompanion
              ? "fixed inset-x-3 bottom-3 z-50 max-h-[60vh] flex flex-col rounded-2xl bg-[#141414]/98 backdrop-blur-xl border border-white/15 shadow-2xl overflow-hidden"
              : "absolute inset-x-3 sm:inset-x-auto sm:right-4 bottom-16 sm:bottom-24 z-40 sm:w-[400px] max-h-[65vh] flex flex-col rounded-2xl bg-[#141414]/96 backdrop-blur-xl border border-white/12 shadow-2xl overflow-hidden"
          }
        >
          <div className="p-3.5 border-b border-white/10 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ListVideo className="w-4 h-4 text-[#E50914]" />
              <span className="text-sm font-bold text-white">Episodes</span>
            </div>
            <div className="flex items-center gap-2">
              {seasonsList.length > 0 && (
                <select
                  value={drawerSeason}
                  onChange={(e) => setDrawerSeason(Number(e.target.value))}
                  className="bg-white/10 border border-white/15 rounded-lg px-2.5 py-1 text-xs font-semibold text-white outline-none cursor-pointer"
                >
                  {seasonsList.map((s) => (
                    <option
                      key={s.seasonNumber}
                      value={s.seasonNumber}
                      className="bg-[#141414] text-white"
                    >
                      {s.name || `Season ${s.seasonNumber}`}
                    </option>
                  ))}
                </select>
              )}
              <button
                onClick={() => setOpenMenu(null)}
                className="p-1 rounded-full hover:bg-white/10 text-[#A3A3A3] hover:text-white cursor-pointer"
                title="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
            {loadingEpisodes ? (
              <div className="py-10 flex items-center justify-center gap-2 text-xs text-[#A3A3A3]">
                <Loader2 className="w-4 h-4 animate-spin text-[#E50914]" />
                <span>Loading episodes...</span>
              </div>
            ) : drawerEpisodes.length === 0 ? (
              <p className="py-8 text-center text-xs text-[#A3A3A3]">
                No episodes found for Season {drawerSeason}.
              </p>
            ) : (
              drawerEpisodes.map((ep, idx) => {
                const isCurrent =
                  drawerSeason === playerSession.season &&
                  ep.episodeNumber === playerSession.episode;
                const prog = showProgressMap[`${ep.seasonNumber}-${ep.episodeNumber}`];
                const progPct =
                  prog && prog.durationSecs > 0
                    ? Math.min(100, Math.round((prog.positionSecs / prog.durationSecs) * 100))
                    : 0;
                const still = tmdbImageUrl(ep.stillPath, "w342");
                const nextEpObj = drawerEpisodes[idx + 1];

                return (
                  <button
                    key={ep.id}
                    onClick={() => {
                      saveProgress(duration > 0 ? duration : currentTime, duration);
                      setOpenMenu(null);
                      startPlayback({
                        tmdbId: playerSession.tmdbId,
                        mediaType: "tv",
                        title: playerSession.title,
                        season: ep.seasonNumber,
                        episode: ep.episodeNumber,
                        episodeTitle: ep.name,
                        posterPath: playerSession.posterPath,
                        backdropPath: playerSession.backdropPath,
                        resumePositionSecs:
                          prog && !prog.completed && prog.positionSecs > 5
                            ? prog.positionSecs
                            : 0,
                        totalEpisodesInSeason: drawerEpisodes.length,
                        nextEpisode: nextEpObj
                          ? {
                              season: nextEpObj.seasonNumber,
                              episode: nextEpObj.episodeNumber,
                              title: nextEpObj.name,
                            }
                          : null,
                      });
                    }}
                    className={`w-full text-left flex gap-3 p-2 rounded-xl border transition-colors cursor-pointer ${
                      isCurrent
                        ? "bg-[#E50914]/18 border-[#E50914]/55"
                        : "bg-white/4 hover:bg-white/10 border-white/6"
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
                      {progPct > 0 && (
                        <div className="absolute bottom-0 inset-x-0 h-1 bg-white/20">
                          <div
                            className="h-full bg-[#E50914]"
                            style={{ width: `${progPct}%` }}
                          />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-white truncate">
                          {ep.episodeNumber}. {ep.name}
                        </span>
                        {isCurrent && (
                          <span className="px-1.5 py-0.5 rounded bg-[#E50914] text-[9px] font-bold uppercase text-white shrink-0">
                            Playing
                          </span>
                        )}
                        {!isCurrent && prog?.completed && (
                          <Check className="w-3.5 h-3.5 text-[#46D369] shrink-0" />
                        )}
                      </div>
                      <p className="text-[11px] text-[#A3A3A3] line-clamp-2 leading-snug">
                        {ep.overview || "No synopsis available."}
                      </p>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Styled Subtitle Overlay (native HLS/MP4 mode) */}
      {!isEmbedSource && !inMiniBar && !isPipMode && activeCueText && (
        <div className="absolute bottom-24 inset-x-0 px-8 flex justify-center pointer-events-none z-20">
          <div
            className={`px-4 py-1.5 rounded-lg bg-black/75 text-white font-semibold text-center max-w-3xl leading-snug shadow-lg ${subtitleClass}`}
            dangerouslySetInnerHTML={{
              __html: activeCueText.replace(/\n/g, "<br/>"),
            }}
          />
        </div>
      )}

      {/* Loading / Resolving / Buffering Spinner */}
      {(resolvingStream || (!isEmbedSource && buffering) || (isEmbedSource && !embedUrl)) &&
        !streamError && (
        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none z-20 gap-3">
          <Loader2 className={`${inMiniBar ? "w-6 h-6" : "w-12 h-12"} text-[#E50914] animate-spin`} />
          {!inMiniBar && (
            <span className="text-xs font-medium text-[#D4D4D4] bg-black/70 px-3 py-1 rounded-full">
              {resolvingStream
                ? "Checking all providers for best available stream..."
                : "Loading stream..."}
            </span>
          )}
        </div>
      )}

      {/* Error State */}
      {streamError && !inMiniBar && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/85 z-30 p-6">
          <div className="max-w-md bg-[#141414] border border-[#E50914]/35 rounded-2xl p-6 text-center space-y-4">
            <AlertTriangle className="w-10 h-10 text-[#E50914] mx-auto" />
            <h3 className="text-lg font-bold text-white">Playback Error</h3>
            <p className="text-sm text-[#A3A3A3]">{streamError}</p>
            <button
              onClick={handleExit}
              className="px-5 py-2 rounded-lg bg-[#E50914] hover:bg-[#F40612] text-white text-sm font-semibold cursor-pointer"
            >
              Back to Browse
            </button>
          </div>
        </div>
      )}

      {/* Failover Toast */}
      {failoverNotice && !inMiniBar && (
        <div className="absolute top-20 left-1/2 -translate-x-1/2 z-30 px-4 py-2 rounded-full bg-amber-500/20 border border-amber-400/40 backdrop-blur-md text-amber-200 text-xs font-semibold pointer-events-none">
          {failoverNotice}
        </div>
      )}

      {/* Slow Stream Quick-Switch Pill */}
      {!isPipMode && !inMiniBar && slowStreamHint && !playing && activeSourceIndex + 1 < resolvedSources.length && (
        <div className="absolute top-20 left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 px-4 py-2 rounded-full bg-[#141414]/95 border border-white/15 backdrop-blur-xl shadow-2xl">
          <span className="text-xs text-[#D4D4D4]">Buffering or slow server?</span>
          <button
            onClick={() => {
              setSlowStreamHint(false);
              triggerFailover();
            }}
            className="px-3 py-1 rounded-full bg-[#E50914] hover:bg-[#F40612] text-white text-xs font-bold cursor-pointer transition-colors"
          >
            Switch to {resolvedSources[activeSourceIndex + 1].providerName} (
            {resolvedSources[activeSourceIndex + 1].latencyMs}ms)
          </button>
        </div>
      )}

      {/* Skipped Intro + Undo Toast */}
      {!isPipMode && !inMiniBar && introToast && (
        <div className="absolute bottom-24 right-8 z-30 flex items-center gap-3 px-4 py-2.5 rounded-xl bg-[#141414]/95 border border-white/15 backdrop-blur-xl shadow-2xl">
          <span className="text-xs font-semibold text-[#F0F0F0]">
            Skipped Intro → {formatTime(introToast.targetPos)}
            {introSourceLabel !== "Default" ? ` (${introSourceLabel})` : ""}
          </span>
          <button
            onClick={undoSkipIntro}
            className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-white/12 hover:bg-white/22 text-xs font-bold text-white cursor-pointer"
          >
            <Undo2 className="w-3.5 h-3.5" />
            Undo
          </button>
        </div>
      )}

      {/* Manual Skip Intro Floating Button */}
      {!isPipMode && !inMiniBar && showManualSkipIntro && introWindow && !introToast && (
        <button
          onClick={() => performSkipIntro(introWindow.end)}
          className="absolute bottom-16 sm:bottom-24 right-3 sm:right-8 z-30 flex items-center gap-2 px-4 sm:px-5 py-2 sm:py-2.5 rounded-lg bg-[#FFFFFF] text-[#0B0B0B] font-bold text-xs sm:text-sm hover:bg-[#E5E5E5] shadow-2xl transition-transform hover:scale-105 cursor-pointer"
        >
          <span>Skip Intro</span>
          <FastForward className="w-4 h-4 fill-black" />
        </button>
      )}

      {/* Manual Skip Credits -> Next Episode Button */}
      {!isPipMode && !inMiniBar && showSkipCredits && nextEpisodeInfo && (
        <button
          onClick={() => {
            saveProgress(duration > 0 ? duration : currentTime, duration);
            startPlayback({
              tmdbId: playerSession.tmdbId,
              mediaType: "tv",
              title: playerSession.title,
              season: nextEpisodeInfo.season,
              episode: nextEpisodeInfo.episode,
              episodeTitle: nextEpisodeInfo.title,
              posterPath: playerSession.posterPath,
              backdropPath: playerSession.backdropPath,
              resumePositionSecs: 0,
            });
          }}
          className="absolute bottom-16 sm:bottom-24 right-3 sm:right-8 z-30 flex items-center gap-2 px-3.5 sm:px-5 py-2 sm:py-2.5 rounded-lg bg-[#E50914] hover:bg-[#F40612] text-white font-bold text-xs sm:text-sm shadow-2xl transition-transform hover:scale-105 cursor-pointer"
        >
          <SkipForward className="w-4 h-4 fill-white" />
          <span>Skip Credits • Next Episode</span>
        </button>
      )}

      {/* Auto-Next Episode Countdown Overlay */}
      {!isPipMode && !inMiniBar && countdownSecs !== null && nextEpisodeInfo && (
        <div className="absolute bottom-16 sm:bottom-28 right-3 sm:right-8 z-30 w-72 sm:w-80 bg-[#141414]/95 backdrop-blur-xl border border-white/15 rounded-2xl p-3.5 sm:p-4 shadow-2xl space-y-3">
          <p className="text-xs font-bold uppercase tracking-wider text-[#A3A3A3]">
            Next Episode in {countdownSecs}s
          </p>
          <p className="text-sm font-bold text-white truncate">
            S{nextEpisodeInfo.season} E{nextEpisodeInfo.episode} •{" "}
            {nextEpisodeInfo.title}
          </p>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setCountdownSecs(0)}
              className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-[#FFFFFF] text-[#0B0B0B] font-bold text-xs hover:bg-[#E5E5E5] cursor-pointer"
            >
              <SkipForward className="w-3.5 h-3.5 fill-black" />
              Play Now
            </button>
            <button
              onClick={() => {
                setCountdownSecs(null);
                setCountdownCancelled(true);
              }}
              className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/18 text-[#F0F0F0] text-xs font-semibold cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Minimalist Functional PiP Overlay (Desktop only; Android OS provides native floating PiP controls) */}
      {!isAndroid && isPipMode && (
        <>
          {/* Top Draggable Hover Header */}
          <div
            data-tauri-drag-region
            className={`absolute top-0 inset-x-0 z-30 h-9 px-2.5 bg-gradient-to-b from-black/85 via-black/45 to-transparent flex items-center justify-between gap-2 transition-opacity duration-200 cursor-grab active:cursor-grabbing ${
              !playing ? "opacity-100" : "opacity-0 group-hover:opacity-100"
            }`}
          >
            <div
              data-tauri-drag-region
              className="flex items-center gap-1.5 min-w-0 flex-1 pointer-events-none"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[#E50914] shrink-0" />
              <span className="text-[11px] font-semibold text-white/95 truncate drop-shadow">
                {playerSession.mediaType === "tv"
                  ? `S${playerSession.season} E${playerSession.episode} • ${playerSession.title}`
                  : playerSession.title}
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {showManualSkipIntro && introWindow && (
                <button
                  onClick={() => performSkipIntro(introWindow.end)}
                  className="px-2 py-0.5 rounded-full bg-[#FFFFFF] text-[#0B0B0B] text-[10px] font-bold hover:bg-[#E5E5E5] cursor-pointer flex items-center gap-1"
                  title="Skip Intro"
                >
                  <FastForward className="w-2.5 h-2.5 fill-black" />
                  Skip
                </button>
              )}
              {playerSession.mediaType === "tv" && nextEpisodeInfo && (
                <button
                  onClick={() => {
                    saveProgress(duration > 0 ? duration : currentTime, duration);
                    startPlayback({
                      tmdbId: playerSession.tmdbId,
                      mediaType: "tv",
                      title: playerSession.title,
                      season: nextEpisodeInfo.season,
                      episode: nextEpisodeInfo.episode,
                      episodeTitle: nextEpisodeInfo.title,
                      posterPath: playerSession.posterPath,
                      backdropPath: playerSession.backdropPath,
                      resumePositionSecs: 0,
                    });
                  }}
                  className="p-1.5 rounded-full bg-black/55 hover:bg-[#E50914] text-white/90 hover:text-white transition-colors cursor-pointer"
                  title={`Next: S${nextEpisodeInfo.season} E${nextEpisodeInfo.episode}`}
                >
                  <SkipForward className="w-3 h-3 fill-current" />
                </button>
              )}
              <button
                onClick={() => api.setPipMode(false).catch(() => {})}
                className="p-1.5 rounded-full bg-black/55 hover:bg-white/20 text-white/90 hover:text-white transition-colors cursor-pointer"
                title="Expand to App (Alt+Shift+Z)"
              >
                <Maximize2 className="w-3 h-3" />
              </button>
              <button
                onClick={handleExit}
                className="p-1.5 rounded-full bg-black/55 hover:bg-[#E50914] text-white/90 hover:text-white transition-colors cursor-pointer"
                title="Close Player & Restore App"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          </div>

          {/* Compact PiP Up-Next Pill */}
          {countdownSecs !== null && nextEpisodeInfo && (
            <div className="absolute bottom-12 right-2.5 z-30 flex items-center gap-2 px-2.5 py-1.5 rounded-full bg-[#141414]/95 border border-white/15 backdrop-blur-md shadow-xl">
              <span className="text-[10px] font-semibold text-[#F0F0F0]">
                Next S{nextEpisodeInfo.season}E{nextEpisodeInfo.episode} ({countdownSecs}s)
              </span>
              <button
                onClick={() => setCountdownSecs(0)}
                className="px-2 py-0.5 rounded-full bg-[#FFFFFF] text-[#0B0B0B] text-[10px] font-bold hover:bg-[#E5E5E5] cursor-pointer"
              >
                Play
              </button>
              <button
                onClick={() => {
                  setCountdownSecs(null);
                  setCountdownCancelled(true);
                }}
                className="p-0.5 text-[#A3A3A3] hover:text-white cursor-pointer"
                title="Cancel Auto-Next"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          {/* Bottom Floating Control Pill */}
          <div
            className={`absolute bottom-3 inset-x-0 z-30 flex justify-center pointer-events-none transition-opacity duration-200 ${
              !playing ? "opacity-100" : "opacity-0 group-hover:opacity-100"
            }`}
          >
            <div className="pointer-events-auto flex items-center gap-1 px-2.5 py-1 rounded-full bg-black/80 backdrop-blur-md border border-white/15 shadow-2xl">
              <button
                onClick={() => seekBy(-10)}
                className="p-1.5 rounded-full hover:bg-white/15 text-[#F0F0F0] cursor-pointer"
                title="Rewind 10s"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={togglePlay}
                className="w-7 h-7 rounded-full bg-[#FFFFFF] text-[#0B0B0B] hover:bg-[#E5E5E5] flex items-center justify-center cursor-pointer"
                title={playing ? "Pause (Space)" : "Play (Space)"}
              >
                {playing ? (
                  <Pause className="w-3.5 h-3.5 fill-black" />
                ) : (
                  <Play className="w-3.5 h-3.5 fill-black ml-0.5" />
                )}
              </button>
              <button
                onClick={() => seekBy(10)}
                className="p-1.5 rounded-full hover:bg-white/15 text-[#F0F0F0] cursor-pointer"
                title="Forward 10s"
              >
                <RotateCw className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={toggleMute}
                className="p-1.5 rounded-full hover:bg-white/15 text-[#F0F0F0] cursor-pointer"
                title={muted ? "Unmute (M)" : "Mute (M)"}
              >
                {muted ? (
                  <VolumeX className="w-3.5 h-3.5 text-[#F40612]" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5" />
                )}
              </button>
              <button
                onClick={() => {
                  const cycle = [1, 1.25, 1.5, 2, 0.75];
                  const idx = cycle.indexOf(playbackRate);
                  const next = cycle[(idx + 1) % cycle.length];
                  changeSpeed(next);
                }}
                className="px-1.5 py-0.5 rounded-full hover:bg-white/15 text-[10px] font-bold text-[#F0F0F0] cursor-pointer tabular-nums"
                title="Cycle Playback Speed"
              >
                {playbackRate}x
              </button>
              {duration > 0 && (
                <span className="px-1.5 text-[10px] font-mono text-[#D4D4D4] tabular-nums">
                  {formatTime(currentTime)}/{formatTime(duration)}
                </span>
              )}
            </div>
          </div>

          {/* Edge-to-edge Hairline Bottom Progress Strip */}
          {duration > 0 && (
            <div className="absolute inset-x-0 bottom-0 z-30 h-[3px] group-hover:h-[5px] transition-all bg-white/15">
              <div
                className="h-full bg-[#E50914] transition-all"
                style={{ width: `${progressPct}%` }}
              />
              <input
                type="range"
                min={0}
                max={duration || 1}
                step={0.5}
                value={currentTime}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  if (isEmbedSource) {
                    sendEmbedCommand(`seek${Math.floor(val)}`);
                    embedProgressRef.current.position = val;
                  } else if (videoRef.current) {
                    videoRef.current.currentTime = val;
                  }
                  setCurrentTime(val);
                }}
                aria-label="PiP Seek"
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
            </div>
          )}
        </>
      )}

      {/* Unified Native FreeFlix Bottom Player HUD (clean, spacious, seamless across loading & playback) */}
      {!isPipMode && !inMiniBar && (
        <div
          className={`pointer-events-none absolute inset-x-0 bottom-0 z-20 px-3 sm:px-6 pb-3 sm:pb-5 pt-10 sm:pt-16 bg-gradient-to-t from-black/95 via-black/70 to-transparent transition-opacity duration-300 ${
            controlsVisible || !playing || openMenu
              ? "opacity-100"
              : "opacity-0"
          }`}
        >
          {/* Seek Bar with buffered-range indicator + larger mobile touch hit target */}
          <div
            className={`mb-2 sm:mb-3 py-1.5 -my-1.5 ${
              controlsVisible || !playing || openMenu ? "pointer-events-auto" : "pointer-events-none"
            }`}
          >
            <div className="relative h-1.5 hover:h-2.5 transition-all rounded-full bg-white/20 cursor-pointer group/seek">
              <div
                className="absolute inset-y-0 left-0 rounded-full bg-white/35 transition-all"
                style={{ width: `${bufferedPct}%` }}
              />
              <div
                className="absolute inset-y-0 left-0 rounded-full bg-[#E50914] transition-all"
                style={{ width: `${progressPct}%` }}
              />
              <input
                type="range"
                min={0}
                max={duration || 1}
                step={0.1}
                value={currentTime}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  if (isEmbedSource) {
                    sendEmbedCommand(`seek${Math.floor(val)}`);
                    embedProgressRef.current.position = val;
                  } else if (videoRef.current) {
                    videoRef.current.currentTime = val;
                  }
                  setCurrentTime(val);
                  bumpControls();
                }}
                aria-label="Seek timeline"
                className="absolute -top-3 -bottom-3 inset-x-0 w-full h-8 opacity-0 cursor-pointer"
              />
            </div>
          </div>

          {/* Controls row */}
          <div
            className={`flex items-center justify-between gap-2 sm:gap-4 ${
              controlsVisible || !playing || openMenu ? "pointer-events-auto" : "pointer-events-none"
            }`}
          >
            {/* Left controls */}
            <div className="flex items-center gap-1 sm:gap-3 min-w-0">
              <button
                onClick={togglePlay}
                className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white cursor-pointer shrink-0"
                title={
                  isTouchUi
                    ? playing
                      ? "Pause"
                      : "Play"
                    : playing
                    ? "Pause (Space)"
                    : "Play (Space)"
                }
              >
                {playing ? (
                  <Pause className="w-4 h-4 sm:w-5 sm:h-5" />
                ) : (
                  <Play className="w-4 h-4 sm:w-5 sm:h-5 fill-current" />
                )}
              </button>

              <span className="text-[11px] sm:text-xs font-mono text-[#D4D4D4] ml-1 sm:ml-2 truncate tabular-nums">
                {formatTime(currentTime)} / {formatTime(duration)}
              </span>
            </div>

            {/* Right controls (ultra-clean minimalist bar) */}
            <div className="flex items-center gap-1 sm:gap-2 relative shrink-0">
              {/* Episodes icon-only button (hidden in portrait where episode list sits below video) */}
              {playerSession.mediaType === "tv" && !showPortraitCompanion && (
                <button
                  onClick={() => {
                    setDrawerSeason(playerSession.season || 1);
                    setOpenMenu((m) => (m === "episodes" ? null : "episodes"));
                  }}
                  aria-label="Episodes"
                  className={`w-9 h-9 rounded-full hover:bg-white/10 flex items-center justify-center cursor-pointer ${
                    openMenu === "episodes" ? "text-[#F40612] bg-white/10" : "text-[#F0F0F0]"
                  }`}
                  title="Seasons & Episodes"
                >
                  <ListVideo className="w-4 h-4" />
                </button>
              )}

              {/* Unified Tabbed Settings Menu (Playback, Server, Captions) */}
              <div className="relative">
                <button
                  onClick={() =>
                    setOpenMenu((m) => (m === "settings" ? null : "settings"))
                  }
                  aria-label="Player Settings"
                  className={`w-9 h-9 rounded-full hover:bg-white/10 flex items-center justify-center cursor-pointer ${
                    openMenu === "settings" ? "text-white bg-white/10" : "text-[#F0F0F0]"
                  }`}
                  title="Settings (Playback, Server & Captions)"
                >
                  <Settings2 className="w-4 h-4" />
                </button>
                {openMenu === "settings" && (
                  <div
                    className={
                      showPortraitCompanion
                        ? "fixed inset-x-3 bottom-3 z-50 max-h-[62vh] flex flex-col rounded-2xl bg-[#141414]/98 backdrop-blur-xl border border-white/15 p-3 shadow-2xl"
                        : "absolute bottom-11 right-0 w-72 max-w-[calc(100vw-2rem)] max-h-[70vh] flex flex-col rounded-xl bg-[#141414]/95 backdrop-blur-xl border border-white/12 p-2.5 shadow-2xl z-40"
                    }
                  >
                    {/* Settings Section Tabs */}
                    <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-white/6 mb-2.5 shrink-0">
                      {(
                        [
                          { id: "playback", label: "Playback" },
                          { id: "server", label: "Server" },
                          { id: "captions", label: "Captions" },
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          onClick={() => setSettingsTab(tab.id)}
                          className={`py-1.5 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                            settingsTab === tab.id
                              ? "bg-white text-black shadow"
                              : "text-[#D4D4D4] hover:text-white"
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    <div className="overflow-y-auto space-y-3 pr-0.5">
                      {settingsTab === "playback" && (
                        <>
                          {/* Playback Speed Pills */}
                          <div>
                            <p className="px-1 py-1 text-[10px] font-bold uppercase tracking-wider text-[#A3A3A3]">
                              Playback Speed
                            </p>
                            <div className="grid grid-cols-3 gap-1">
                              {[0.75, 1, 1.25, 1.5, 1.75, 2].map((rate) => (
                                <button
                                  key={rate}
                                  onClick={() => changeSpeed(rate)}
                                  className={`py-1.5 rounded-lg text-xs font-semibold cursor-pointer tabular-nums ${
                                    playbackRate === rate
                                      ? "bg-[#E50914] text-white"
                                      : "bg-white/8 text-[#D4D4D4] hover:bg-white/15"
                                  }`}
                                >
                                  {rate}x
                                </button>
                              ))}
                            </div>
                          </div>

                          {/* Quality */}
                          {activeQualities.length > 0 ? (
                            <div>
                              <p className="px-1 py-1 text-[10px] font-bold uppercase tracking-wider text-[#A3A3A3]">
                                Video Quality
                              </p>
                              <div className="max-h-36 overflow-y-auto space-y-1">
                                <button
                                  onClick={() => {
                                    setSelectedQuality(-1);
                                    if (isEmbedSource) {
                                      sendEmbedCommand("setQuality", -1);
                                    } else if (hlsRef.current) {
                                      hlsRef.current.currentLevel = -1;
                                    }
                                    setOpenMenu(null);
                                  }}
                                  className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs cursor-pointer ${
                                    selectedQuality === -1
                                      ? "bg-[#E50914] text-white font-semibold"
                                      : "text-[#D4D4D4] hover:bg-white/10"
                                  }`}
                                >
                                  Auto (Best)
                                </button>
                                {activeQualities.map((q) => (
                                  <button
                                    key={q.index}
                                    onClick={() => {
                                      setSelectedQuality(q.index);
                                      if (isEmbedSource) {
                                        sendEmbedCommand("setQuality", q.index);
                                      } else if (hlsRef.current) {
                                        hlsRef.current.currentLevel = q.index;
                                      }
                                      setOpenMenu(null);
                                    }}
                                    className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs cursor-pointer ${
                                      selectedQuality === q.index
                                        ? "bg-[#E50914] text-white font-semibold"
                                        : "text-[#D4D4D4] hover:bg-white/10"
                                    }`}
                                  >
                                    {q.label}
                                  </button>
                                ))}
                              </div>
                            </div>
                          ) : isEmbedSource ? (
                            <div className="space-y-1.5">
                              <p className="px-1 text-[11px] text-[#A3A3A3] leading-snug">
                                {activeSource?.providerName || "This source"} exposes quality options inside Host UI.
                              </p>
                              <button
                                onClick={() => {
                                  setOpenMenu(null);
                                  setCleanEmbedHud(false);
                                }}
                                className="w-full py-1.5 px-2.5 rounded-lg bg-[#E50914] hover:bg-[#E50914] text-xs font-semibold text-white cursor-pointer"
                              >
                                Open {activeSource?.providerName || "Source"} Native UI
                              </button>
                            </div>
                          ) : (
                            <p className="px-1 text-[11px] text-[#A3A3A3]">
                              Stream quality: {activeSource?.quality || "Auto"}
                            </p>
                          )}

                          {/* Screen Fit */}
                          <div className="pt-2 border-t border-white/10">
                            <p className="px-1 py-1 text-[10px] font-bold uppercase tracking-wider text-[#A3A3A3]">
                              Screen Fit
                            </p>
                            <div className="grid grid-cols-2 gap-1">
                              {(["contain", "cover"] as const).map((fitMode) => (
                                <button
                                  key={fitMode}
                                  onClick={() => {
                                    setVideoFit(fitMode);
                                    setOpenMenu(null);
                                  }}
                                  className={`py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                                    videoFit === fitMode
                                      ? "bg-white text-black"
                                      : "bg-white/8 text-[#D4D4D4] hover:bg-white/15"
                                  }`}
                                >
                                  {fitMode === "contain" ? "Fit" : "Zoom Fill"}
                                </button>
                              ))}
                            </div>
                          </div>

                          {/* TV Intro Skip / Next Ep / Android System PiP */}
                          {(playerSession.mediaType === "tv" || canUseOsPip) && (
                            <div className="pt-2 border-t border-white/10 space-y-1.5">
                              {playerSession.mediaType === "tv" && (
                                <div className="flex items-center justify-between gap-2 px-1">
                                  <span className="text-[11px] font-semibold text-[#D4D4D4]">
                                    Auto Skip Intro
                                  </span>
                                  <button
                                    onClick={() => {
                                      const next = !autoSkipIntro;
                                      setAutoSkipIntro(next);
                                      saveSettings({
                                        auto_skip_intro: next ? "true" : "false",
                                      }).catch(() => {});
                                    }}
                                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                                      autoSkipIntro
                                        ? "bg-[#E50914] text-white"
                                        : "bg-white/10 text-[#D4D4D4] hover:bg-white/18"
                                    }`}
                                  >
                                    {autoSkipIntro ? "ON" : "OFF"}
                                  </button>
                                </div>
                              )}
                              {playerSession.mediaType === "tv" && nextEpisodeInfo && (
                                <button
                                  onClick={() => {
                                    setOpenMenu(null);
                                    saveProgress(duration > 0 ? duration : currentTime, duration);
                                    startPlayback({
                                      tmdbId: playerSession.tmdbId,
                                      mediaType: "tv",
                                      title: playerSession.title,
                                      season: nextEpisodeInfo.season,
                                      episode: nextEpisodeInfo.episode,
                                      episodeTitle: nextEpisodeInfo.title,
                                      posterPath: playerSession.posterPath,
                                      backdropPath: playerSession.backdropPath,
                                      resumePositionSecs: 0,
                                    });
                                  }}
                                  className="w-full py-1.5 px-2.5 rounded-lg bg-white/8 hover:bg-white/15 text-xs font-semibold text-white flex items-center justify-between cursor-pointer"
                                >
                                  <span>Next Episode</span>
                                  <span className="text-[11px] text-[#A3A3A3] font-mono">
                                    S{nextEpisodeInfo.season}E{nextEpisodeInfo.episode}
                                  </span>
                                </button>
                              )}
                              {canUseOsPip && (
                                <button
                                  onClick={triggerOsPip}
                                  className="w-full py-1.5 px-2.5 rounded-lg bg-white/8 hover:bg-white/15 text-xs font-semibold text-white flex items-center justify-between cursor-pointer"
                                >
                                  <span>Float Over Apps (PiP)</span>
                                  <PictureInPicture2 className="w-3.5 h-3.5 text-[#A3A3A3]" />
                                </button>
                              )}
                            </div>
                          )}
                        </>
                      )}

                      {settingsTab === "server" && (
                        <>
                          <div className="flex items-center justify-between px-1">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-[#A3A3A3]">
                              Stream Servers ({resolvedSources.length})
                            </span>
                            {useIspTunnel && (
                              <span className="text-[10px] font-semibold text-[#46D369]">
                                DoH 1.1.1.1 ON
                              </span>
                            )}
                          </div>
                          <div className="max-h-44 overflow-y-auto space-y-1">
                            {resolvedSources.map((src, idx) => (
                              <button
                                key={`${src.providerName}-${idx}`}
                                onClick={() => {
                                  if (isEmbedSource) {
                                    seekTimestampRef.current = embedProgressRef.current.position;
                                  } else if (videoRef.current) {
                                    seekTimestampRef.current = videoRef.current.currentTime;
                                  }
                                  setActiveSourceIndex(idx);
                                  setOpenMenu(null);
                                }}
                                className={`w-full text-left px-2.5 py-2 rounded-lg text-xs flex items-center justify-between gap-2 cursor-pointer ${
                                  idx === activeSourceIndex
                                    ? "bg-[#E50914] text-white font-semibold"
                                    : "text-[#D4D4D4] hover:bg-white/10"
                                }`}
                              >
                                <span className="flex items-center gap-1.5 truncate">
                                  <span>{src.providerName}</span>
                                  {idx === 0 && (
                                    <span className="px-1.5 py-0.5 rounded bg-[#46D369]/20 text-[#86EFAC] text-[9px] font-bold uppercase">
                                      Best
                                    </span>
                                  )}
                                </span>
                                <span className="opacity-80 shrink-0 font-mono text-[11px]">
                                  {src.quality}
                                  {src.latencyMs > 0 ? ` • ${src.latencyMs}ms` : ""}
                                </span>
                              </button>
                            ))}
                          </div>

                          {isEmbedSource && (
                            <div className="pt-2 border-t border-white/10 space-y-2">
                              {activeSource?.tunnelUrl && (
                                <div className="flex items-center justify-between gap-2 px-1">
                                  <span className="text-[11px] font-semibold text-[#D4D4D4]">
                                    Bypass ISP (DoH 1.1.1.1)
                                  </span>
                                  <button
                                    onClick={() => {
                                      const nextTunnel = !useIspTunnel;
                                      setAndroidIspBypassEnabled(nextTunnel);
                                      setUseIspTunnel(nextTunnel);
                                      setBuffering(true);
                                      if (nextTunnel && settings?.doh_enabled === "false") {
                                        saveSettings({ doh_enabled: "true" }).catch(() => {});
                                      }
                                      setEmbedReloadKey((k) => k + 1);
                                      setOpenMenu(null);
                                    }}
                                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                                      useIspTunnel
                                        ? "bg-[#46D369]/18 text-[#BBF7D0] border border-[#46D369]/40"
                                        : "bg-white/10 text-[#D4D4D4] hover:bg-white/18"
                                    }`}
                                  >
                                    {useIspTunnel ? "ON" : "OFF"}
                                  </button>
                                </div>
                              )}
                              <div className="space-y-1 px-1">
                                <p className="text-[10px] font-bold uppercase tracking-wider text-[#A3A3A3]">
                                  Player Overlay
                                </p>
                                <div className="grid grid-cols-2 gap-1">
                                  <button
                                    onClick={() => {
                                      setCleanEmbedHud(true);
                                      setOpenMenu(null);
                                    }}
                                    className={`py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                                      cleanEmbedHud
                                        ? "bg-white text-black"
                                        : "bg-white/8 text-[#D4D4D4] hover:bg-white/15"
                                    }`}
                                  >
                                    FreeFlix HUD
                                  </button>
                                  <button
                                    onClick={() => {
                                      setCleanEmbedHud(false);
                                      setOpenMenu(null);
                                    }}
                                    className={`py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                                      !cleanEmbedHud
                                        ? "bg-white text-black"
                                        : "bg-white/8 text-[#D4D4D4] hover:bg-white/15"
                                    }`}
                                  >
                                    Host UI
                                  </button>
                                </div>
                              </div>
                            </div>
                          )}
                        </>
                      )}

                      {settingsTab === "captions" && (
                        <>
                          {activeSubtitles.length > 0 && (
                            <div>
                              <p className="px-1 py-1 text-[10px] font-bold uppercase tracking-wider text-[#A3A3A3]">
                                Subtitle Tracks
                              </p>
                              <div className="max-h-36 overflow-y-auto space-y-1">
                                <button
                                  onClick={() => {
                                    setSelectedSubtitle(-1);
                                    if (isEmbedSource) {
                                      sendEmbedCommand("setSubtitle", -1);
                                    } else if (hlsRef.current) {
                                      hlsRef.current.subtitleTrack = -1;
                                    } else if (videoRef.current) {
                                      const textTracks = videoRef.current.textTracks;
                                      for (let i = 0; i < textTracks.length; i++) {
                                        textTracks[i].mode = "disabled";
                                      }
                                    }
                                    setOpenMenu(null);
                                  }}
                                  className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs cursor-pointer ${
                                    selectedSubtitle === -1
                                      ? "bg-[#E50914] text-white font-semibold"
                                      : "text-[#D4D4D4] hover:bg-white/10"
                                  }`}
                                >
                                  Off
                                </button>
                                {activeSubtitles.map((t) => (
                                  <button
                                    key={t.index}
                                    onClick={() => {
                                      setSelectedSubtitle(t.index);
                                      if (isEmbedSource) {
                                        sendEmbedCommand("setSubtitle", t.index);
                                      } else if (hlsRef.current) {
                                        hlsRef.current.subtitleTrack = t.index;
                                      } else if (videoRef.current) {
                                        const textTracks = videoRef.current.textTracks;
                                        for (let i = 0; i < textTracks.length; i++) {
                                          textTracks[i].mode =
                                            i === t.index ? "showing" : "disabled";
                                        }
                                      }
                                      setOpenMenu(null);
                                    }}
                                    className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs cursor-pointer ${
                                      selectedSubtitle === t.index
                                        ? "bg-[#E50914] text-white font-semibold"
                                        : "text-[#D4D4D4] hover:bg-white/10"
                                    }`}
                                  >
                                    {t.label}
                                    {t.lang ? ` (${t.lang})` : ""}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}

                          {activeAudioTracks.length > 0 && (
                            <div>
                              <p className="px-1 py-1 text-[10px] font-bold uppercase tracking-wider text-[#A3A3A3]">
                                Audio Track
                              </p>
                              <div className="max-h-28 overflow-y-auto space-y-1">
                                {activeAudioTracks.map((t) => (
                                  <button
                                    key={t.index}
                                    onClick={() => {
                                      setSelectedAudio(t.index);
                                      if (isEmbedSource) {
                                        sendEmbedCommand("setAudio", t.index);
                                      } else if (hlsRef.current) {
                                        hlsRef.current.audioTrack = t.index;
                                      }
                                      setOpenMenu(null);
                                    }}
                                    className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs cursor-pointer ${
                                      selectedAudio === t.index
                                        ? "bg-[#E50914] text-white font-semibold"
                                        : "text-[#D4D4D4] hover:bg-white/10"
                                    }`}
                                  >
                                    {t.label}
                                    {t.lang ? ` (${t.lang})` : ""}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}

                          {supportsLanguageParam && (
                            <div>
                              <p className="px-1 py-1 text-[10px] font-bold uppercase tracking-wider text-[#A3A3A3]">
                                Preferred Language ({activeSource?.providerName})
                              </p>
                              <div className="max-h-32 overflow-y-auto grid grid-cols-2 gap-1">
                                {LANGUAGE_OPTIONS.map((opt) => (
                                  <button
                                    key={opt.code}
                                    onClick={() => changeLanguage(opt.code)}
                                    className={`text-left px-2 py-1.5 rounded-lg text-xs flex items-center justify-between cursor-pointer ${
                                      embedLang === opt.code
                                        ? "bg-[#E50914] text-white font-semibold"
                                        : "bg-white/5 text-[#D4D4D4] hover:bg-white/12"
                                    }`}
                                  >
                                    <span className="truncate">{opt.label}</span>
                                    <span className="text-[10px] opacity-70 uppercase ml-1">
                                      {opt.code}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}

                          {!isEmbedSource && (
                            <div className="pt-2 border-t border-white/10 space-y-2">
                              <div className="flex items-center justify-between text-xs px-1">
                                <span className="text-[#A3A3A3]">Size</span>
                                <div className="flex gap-1">
                                  {(["sm", "md", "lg"] as const).map((sz) => (
                                    <button
                                      key={sz}
                                      onClick={() => setSubtitleSize(sz)}
                                      className={`px-2 py-0.5 rounded text-[11px] uppercase cursor-pointer ${
                                        subtitleSize === sz
                                          ? "bg-white text-black font-bold"
                                          : "bg-white/10 text-[#D4D4D4]"
                                      }`}
                                    >
                                      {sz}
                                    </button>
                                  ))}
                                </div>
                              </div>
                              <div className="flex items-center justify-between text-xs px-1">
                                <span className="text-[#A3A3A3]">
                                  Delay ({subtitleDelay > 0 ? `+${subtitleDelay}` : subtitleDelay}s)
                                </span>
                                <div className="flex gap-1">
                                  <button
                                    onClick={() =>
                                      setSubtitleDelay((d) => Number((d - 0.5).toFixed(1)))
                                    }
                                    className="px-2 py-0.5 rounded bg-white/10 text-[#F0F0F0] cursor-pointer"
                                  >
                                    -0.5s
                                  </button>
                                  <button
                                    onClick={() =>
                                      setSubtitleDelay((d) => Number((d + 0.5).toFixed(1)))
                                    }
                                    className="px-2 py-0.5 rounded bg-white/10 text-[#F0F0F0] cursor-pointer"
                                  >
                                    +0.5s
                                  </button>
                                </div>
                              </div>
                            </div>
                          )}

                          {isEmbedSource && activeSubtitles.length === 0 && (
                            <div className="space-y-2">
                              <p className="px-1 text-[11px] text-[#A3A3A3] leading-snug">
                                {supportsLanguageParam
                                  ? "For per-track cues or custom styling, open the source player controls."
                                  : `${activeSource?.providerName || "This source"} manages captions inside its native player bar.`}
                              </p>
                              <button
                                onClick={() => {
                                  setOpenMenu(null);
                                  setCleanEmbedHud(false);
                                }}
                                className="w-full py-1.5 px-3 rounded-lg bg-white/12 hover:bg-white/20 text-xs font-semibold text-white cursor-pointer"
                              >
                                Open {activeSource?.providerName || "Source"} CC Menu
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Picture in Picture (Desktop only; mobile Mini-Player bubble lives in top-right) */}
              {!isMobileShell && (
                <button
                  onClick={togglePiP}
                  className="w-9 h-9 rounded-full hover:bg-white/10 flex items-center justify-center text-[#F0F0F0] cursor-pointer"
                  title="Picture in Picture (Alt+Shift+Z)"
                >
                  <PictureInPicture2 className="w-4 h-4" />
                </button>
              )}

              {/* Fullscreen */}
              <button
                onClick={toggleFullscreen}
                className="w-9 h-9 rounded-full hover:bg-white/10 flex items-center justify-center text-[#F0F0F0] cursor-pointer"
                title={
                  showPortraitCompanion
                    ? "Landscape Fullscreen"
                    : isTouchUi
                    ? "Portrait Info"
                    : "Fullscreen (F)"
                }
              >
                {isFullscreen && !showPortraitCompanion ? (
                  <Minimize className="w-4 h-4" />
                ) : (
                  <Maximize className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>
        </div>
      )}
      </div>
      </div>

      {/* Mobile In-App Docked Mini-Player Info & Controls (YouTube/Netflix Mobile style) */}
      {inMiniBar && (
        <div className="flex-1 min-w-0 h-full px-3 flex items-center justify-between gap-2 relative">
          <button
            onClick={expandFromMobileMini}
            className="flex-1 min-w-0 text-left py-1.5 cursor-pointer"
          >
            <p className="text-xs font-bold text-white truncate">
              {playerSession.title}
            </p>
            <p className="text-[11px] text-[#A3A3A3] truncate">
              {playerSession.mediaType === "tv"
                ? `S${playerSession.season} • E${playerSession.episode}${
                    playerSession.episodeTitle ? ` — ${playerSession.episodeTitle}` : ""
                  }`
                : activeSource?.providerName || "Tap to expand"}
            </p>
          </button>

          <div className="flex items-center gap-0.5 shrink-0">
            <button
              onClick={togglePlay}
              aria-label={playing ? "Pause" : "Play"}
              className="w-9 h-9 rounded-full hover:bg-white/10 flex items-center justify-center text-white cursor-pointer"
            >
              {playing ? (
                <Pause className="w-4 h-4" />
              ) : (
                <Play className="w-4 h-4 fill-white ml-0.5" />
              )}
            </button>
            <button
              onClick={handleExit}
              aria-label="Close Mini-Player"
              className="w-9 h-9 rounded-full hover:bg-white/10 flex items-center justify-center text-[#D4D4D4] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {duration > 0 && (
            <div className="absolute inset-x-0 bottom-0 h-[2px] bg-white/10">
              <div
                className="h-full bg-[#E50914] transition-all"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          )}
        </div>
      )}

      {/* Portrait Companion Panel on Phone (Episode Info, Episodes, Suggested Watches) */}
      {showPortraitCompanion && (
        <PlayerPortraitPanel
          playerSession={playerSession}
          mediaDetails={mediaDetails}
          seasonsList={seasonsList}
          drawerSeason={drawerSeason}
          setDrawerSeason={setDrawerSeason}
          drawerEpisodes={drawerEpisodes}
          loadingEpisodes={loadingEpisodes}
          showProgressMap={showProgressMap}
          suggestedWatches={suggestedWatches}
          inWatchlist={isWatchlisted(playerSession.tmdbId, playerSession.mediaType)}
          autoSkipIntro={autoSkipIntro}
          onToggleWatchlist={() =>
            toggleWatchlist({
              tmdbId: playerSession.tmdbId,
              mediaType: playerSession.mediaType,
              title: playerSession.title,
              posterPath: playerSession.posterPath,
              backdropPath: playerSession.backdropPath,
              voteAverage: mediaDetails?.voteAverage ?? null,
              releaseDate: mediaDetails?.releaseDate ?? null,
            })
          }
          onToggleAutoSkip={() => {
            const next = !autoSkipIntro;
            setAutoSkipIntro(next);
            saveSettings({ auto_skip_intro: next ? "true" : "false" }).catch(() => {});
          }}
          onEnterLandscape={() => {
            enterAndroidFullscreenLandscape();
            setIsFullscreen(true);
          }}
          onSelectEpisode={(ep, nextEpObj) => {
            saveProgress(duration > 0 ? duration : currentTime, duration);
            const prog = showProgressMap[`${ep.seasonNumber}-${ep.episodeNumber}`];
            startPlayback({
              tmdbId: playerSession.tmdbId,
              mediaType: "tv",
              title: playerSession.title,
              season: ep.seasonNumber,
              episode: ep.episodeNumber,
              episodeTitle: ep.name,
              posterPath: playerSession.posterPath,
              backdropPath: playerSession.backdropPath,
              resumePositionSecs:
                prog && !prog.completed && prog.positionSecs > 5
                  ? prog.positionSecs
                  : 0,
              totalEpisodesInSeason: drawerEpisodes.length,
              nextEpisode: nextEpObj
                ? {
                    season: nextEpObj.seasonNumber,
                    episode: nextEpObj.episodeNumber,
                    title: nextEpObj.name,
                  }
                : null,
            });
          }}
          onPlaySuggested={(item) =>
            startPlayback({
              tmdbId: item.id,
              mediaType: item.mediaType,
              title: item.title,
              season: item.mediaType === "tv" ? 1 : 0,
              episode: item.mediaType === "tv" ? 1 : 0,
              posterPath: item.posterPath,
              backdropPath: item.backdropPath,
            })
          }
          onOpenDetails={(item) => {
            handleExit();
            openDetails(item.id, item.mediaType);
          }}
        />
      )}
    </div>
  );
}
