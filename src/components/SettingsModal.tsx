import {
  Check,
  Cloud,
  Download,
  KeyRound,
  QrCode,
  RefreshCw,
  Save,
  Server,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { isAndroidPlatform } from "../lib/androidBridge";
import { formatRelativeSyncTime } from "../lib/syncCode";
import { api, type ProxyStats } from "../lib/tauri";
import { useAppStore } from "../store/useAppStore";

export function SettingsModal() {
  const {
    settings,
    settingsOpen,
    setSettingsOpen,
    setSyncOpen,
    saveSettings,
    syncing,
    lastSyncError,
    updateInfo,
    updateChecking,
    updateInstalling,
    updateProgress,
    updateStatusMessage,
    checkUpdates,
    installAvailableUpdate,
  } = useAppStore();

  const [tmdbKey, setTmdbKey] = useState("");
  const [primewireDomain, setPrimewireDomain] = useState("https://primewire.mov");
  const [vidfastDomain, setVidfastDomain] = useState("https://vidfast.pro");
  const [vidsrcDomain, setVidsrcDomain] = useState("https://vidsrc.sh");
  const [vidcoreDomain, setVidcoreDomain] = useState("https://vidcore.org");
  const [vidlinkDomain, setVidlinkDomain] = useState("https://vidlink.pro");
  const [addonUrl, setAddonUrl] = useState("");
  const [subLang, setSubLang] = useState("en");
  const [autoplay, setAutoplay] = useState(true);
  const [autoSkipIntro, setAutoSkipIntro] = useState(true);
  const [autoSkipCredits, setAutoSkipCredits] = useState(true);
  const [introSkipSecs, setIntroSkipSecs] = useState("85");
  const [quality, setQuality] = useState("1080p");
  const [hwAccel, setHwAccel] = useState(true);
  const [dohEnabled, setDohEnabled] = useState(true);
  const [ispTunnelAlways, setIspTunnelAlways] = useState(false);
  const [bufferMb, setBufferMb] = useState("64");
  const [updateManifestUrl, setUpdateManifestUrl] = useState("");
  const [appVersion, setAppVersion] = useState("0.1.0");
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [cacheCleared, setCacheCleared] = useState(false);
  const [proxyStats, setProxyStats] = useState<ProxyStats | null>(null);

  useEffect(() => {
    if (settings && settingsOpen) {
      setTmdbKey(settings.tmdb_api_key || "");
      setPrimewireDomain(settings.primewire_domain || "https://primewire.mov");
      setVidfastDomain(settings.vidfast_domain || "https://vidfast.pro");
      setVidsrcDomain(settings.vidsrc_domain || "https://vidsrc.sh");
      setVidcoreDomain(settings.vidcore_domain || "https://vidcore.org");
      setVidlinkDomain(settings.vidlink_domain || "https://vidlink.pro");
      setAddonUrl(settings.stream_addon_url || "");
      setSubLang(settings.default_subtitle_lang || "en");
      setAutoplay(settings.autoplay_next_episode !== "false");
      setAutoSkipIntro(settings.auto_skip_intro !== "false");
      setAutoSkipCredits(settings.auto_skip_credits !== "false");
      setIntroSkipSecs(settings.intro_skip_secs || "85");
      setQuality(settings.preferred_quality || "1080p");
      setHwAccel(settings.hardware_acceleration !== "false");
      setDohEnabled(settings.doh_enabled !== "false");
      setIspTunnelAlways(settings.isp_tunnel_mode === "always");
      setBufferMb(settings.proxy_buffer_size_mb || "64");
      setUpdateManifestUrl(settings.update_manifest_url || "");
      setSavedToast(false);
      setSaveError(null);
      setCacheCleared(false);
      api.getAppVersion().then(setAppVersion).catch(() => {});
      api.getProxyStats().then(setProxyStats).catch(() => {});
    }
  }, [settings, settingsOpen]);

  if (!settingsOpen) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveError(null);
    setSaving(true);
    try {
      await saveSettings({
        tmdb_api_key: tmdbKey.trim(),
        primewire_domain: primewireDomain.trim() || "https://primewire.mov",
        vidfast_domain: vidfastDomain.trim() || "https://vidfast.pro",
        vidsrc_domain: vidsrcDomain.trim() || "https://vidsrc.sh",
        vidcore_domain: vidcoreDomain.trim() || "https://vidcore.org",
        vidlink_domain: vidlinkDomain.trim() || "https://vidlink.pro",
        stream_addon_url: addonUrl.trim(),
        default_subtitle_lang: subLang,
        autoplay_next_episode: autoplay ? "true" : "false",
        auto_skip_intro: autoSkipIntro ? "true" : "false",
        auto_skip_credits: autoSkipCredits ? "true" : "false",
        intro_skip_secs: introSkipSecs,
        preferred_quality: quality,
        hardware_acceleration: hwAccel ? "true" : "false",
        doh_enabled: dohEnabled ? "true" : "false",
        isp_tunnel_mode: ispTunnelAlways ? "always" : "off",
        proxy_buffer_size_mb: bufferMb,
        update_manifest_url: updateManifestUrl.trim(),
      });
      setSavedToast(true);
      setTimeout(() => setSavedToast(false), 2500);
    } catch (err: unknown) {
      setSaveError(
        typeof err === "object" && err !== null && "message" in err
          ? String((err as { message: unknown }).message)
          : String(err)
      );
    } finally {
      setSaving(false);
    }
  };

  const handleClearCache = async () => {
    await api.clearCaches();
    setCacheCleared(true);
    api.getProxyStats().then(setProxyStats).catch(() => {});
    setTimeout(() => setCacheCleared(false), 2500);
  };

  const handleCheckUpdates = async () => {
    if (updateManifestUrl.trim() !== (settings?.update_manifest_url || "")) {
      await saveSettings({ update_manifest_url: updateManifestUrl.trim() });
    }
    await checkUpdates(false);
  };

  const handleInstallUpdate = async () => {
    await installAvailableUpdate();
  };

  const isSyncLinked = (settings?.sync_code || "").trim().length >= 12;
  const lastSyncedTs = Number(settings?.sync_last_at || 0);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-2 sm:p-4"
      onClick={() => setSettingsOpen(false)}
    >
      <div
        className="w-full max-w-xl max-h-[92vh] sm:max-h-[90vh] flex flex-col bg-[#14141A] border border-white/12 rounded-2xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-white/10 flex items-center justify-between shrink-0">
          <h2 className="text-lg font-bold text-white">Settings</h2>
          <button
            onClick={() => setSettingsOpen(false)}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-4 sm:p-6 space-y-4 sm:space-y-5 overflow-y-auto">
          <div className="space-y-1.5">
            <label className="flex items-center justify-between gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-400">
              <span className="flex items-center gap-2">
                <KeyRound className="w-3.5 h-3.5 text-red-500" />
                TMDB API Key or Read Access Token
              </span>
              {tmdbKey.trim().length > 0 ? (
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-bold normal-case whitespace-nowrap shrink-0">
                  Custom Key Active
                </span>
              ) : settings?.has_builtin_tmdb_key === "true" ? (
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-bold normal-case whitespace-nowrap shrink-0">
                  Built-in Key Active
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full bg-blue-500/15 border border-blue-500/35 text-blue-300 text-[10px] font-bold normal-case whitespace-nowrap shrink-0">
                  Keyless Fallback Active
                </span>
              )}
            </label>
            <input
              type="password"
              value={tmdbKey}
              onChange={(e) => setTmdbKey(e.target.value)}
              placeholder={
                settings?.has_builtin_tmdb_key === "true"
                  ? "Built-in TMDB key active (optional override)..."
                  : "Optional: paste your TMDB v3 API key or v4 Bearer token..."
              }
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#0B0B0F] border border-white/12 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-red-500"
            />
            <p className="text-[11px] text-zinc-500">
              Optional override stored locally in SQLite. Works out-of-the-box with built-in TMDB / keyless fallback.
            </p>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Primary PrimeWire Domain
            </label>
            <input
              type="url"
              value={primewireDomain}
              onChange={(e) => setPrimewireDomain(e.target.value)}
              placeholder="https://primewire.mov"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#0B0B0F] border border-white/12 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-red-500"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                VidFast Domain
              </label>
              <input
                type="url"
                value={vidfastDomain}
                onChange={(e) => setVidfastDomain(e.target.value)}
                placeholder="https://vidfast.pro"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#0B0B0F] border border-white/12 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-red-500"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                VidLink Domain
              </label>
              <input
                type="url"
                value={vidlinkDomain}
                onChange={(e) => setVidlinkDomain(e.target.value)}
                placeholder="https://vidlink.pro"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#0B0B0F] border border-white/12 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-red-500"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                VidSrc Domain
              </label>
              <input
                type="url"
                value={vidsrcDomain}
                onChange={(e) => setVidsrcDomain(e.target.value)}
                placeholder="https://vidsrc.sh"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#0B0B0F] border border-white/12 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-red-500"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                VidCore Domain
              </label>
              <input
                type="url"
                value={vidcoreDomain}
                onChange={(e) => setVidcoreDomain(e.target.value)}
                placeholder="https://vidcore.org"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#0B0B0F] border border-white/12 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-red-500"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Stream Addon Endpoint (Optional Direct HLS/MP4)
            </label>
            <input
              type="url"
              value={addonUrl}
              onChange={(e) => setAddonUrl(e.target.value)}
              placeholder="https://your-addon.example.com"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#0B0B0F] border border-white/12 text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-red-500"
            />
            <p className="text-[11px] text-zinc-500">
              Stremio-compatible HTTP JSON stream addon URL routed through the Rust HLS proxy.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Preferred Quality
              </label>
              <select
                value={quality}
                onChange={(e) => setQuality(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#0B0B0F] border border-white/12 text-sm text-white focus:outline-none"
              >
                <option value="2160p">4K (2160p)</option>
                <option value="1080p">Full HD (1080p)</option>
                <option value="720p">HD (720p)</option>
                <option value="auto">Auto</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Default Language (Audio &amp; Subtitles)
              </label>
              <select
                value={subLang}
                onChange={(e) => setSubLang(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#0B0B0F] border border-white/12 text-sm text-white focus:outline-none"
              >
                <option value="en">English (en)</option>
                <option value="es">Spanish (es)</option>
                <option value="fr">French (fr)</option>
                <option value="de">German (de)</option>
                <option value="it">Italian (it)</option>
                <option value="pt">Portuguese (pt)</option>
                <option value="ja">Japanese (ja)</option>
                <option value="ko">Korean (ko)</option>
                <option value="hi">Hindi (hi)</option>
                <option value="ar">Arabic (ar)</option>
                <option value="off">Subtitles Off</option>
              </select>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold uppercase tracking-wider text-zinc-400">
                TV Intro Skip Length
              </span>
              <span className="font-mono text-white font-semibold">
                {introSkipSecs}s
              </span>
            </div>
            <input
              type="range"
              min={45}
              max={120}
              step={5}
              value={Number(introSkipSecs)}
              onChange={(e) => setIntroSkipSecs(e.target.value)}
              className="w-full accent-red-600"
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold uppercase tracking-wider text-zinc-400">
                Local Proxy Ring Buffer Size
              </span>
              <span className="font-mono text-white font-semibold">
                {bufferMb} MB
              </span>
            </div>
            <input
              type="range"
              min={16}
              max={128}
              step={16}
              value={Number(bufferMb)}
              onChange={(e) => setBufferMb(e.target.value)}
              className="w-full accent-red-600"
            />
            {proxyStats && (
              <div className="flex items-center justify-between px-3 py-2 rounded-lg bg-[#0B0B0F] border border-white/8 text-[11px] text-zinc-400">
                <span className="flex items-center gap-1.5">
                  <Server className="w-3.5 h-3.5 text-emerald-400" />
                  Proxy 127.0.0.1:{proxyStats.port}
                </span>
                <span className="font-mono text-zinc-300">
                  {proxyStats.cachedSegments} segs •{" "}
                  {(proxyStats.cachedBytes / (1024 * 1024)).toFixed(1)} /{" "}
                  {(proxyStats.maxBytes / (1024 * 1024)).toFixed(0)} MB
                </span>
              </div>
            )}
          </div>

          <div className="space-y-3 pt-1">
            <label className="flex items-center justify-between p-3 rounded-xl bg-[#0B0B0F] border border-white/8 cursor-pointer">
              <div>
                <p className="text-sm font-medium text-white">
                  Auto Skip TV Intros
                </p>
                <p className="text-xs text-zinc-500">
                  Automatically skip opening intros on TV episodes (with Undo option)
                </p>
              </div>
              <input
                type="checkbox"
                checked={autoSkipIntro}
                onChange={(e) => setAutoSkipIntro(e.target.checked)}
                className="w-4 h-4 accent-red-600"
              />
            </label>

            <label className="flex items-center justify-between p-3 rounded-xl bg-[#0B0B0F] border border-white/8 cursor-pointer">
              <div>
                <p className="text-sm font-medium text-white">
                  Auto Skip Credits (Next Episode)
                </p>
                <p className="text-xs text-zinc-500">
                  Start next-episode countdown automatically when end credits begin
                </p>
              </div>
              <input
                type="checkbox"
                checked={autoSkipCredits}
                onChange={(e) => setAutoSkipCredits(e.target.checked)}
                className="w-4 h-4 accent-red-600"
              />
            </label>

            <label className="flex items-center justify-between p-3 rounded-xl bg-[#0B0B0F] border border-white/8 cursor-pointer">
              <div>
                <p className="text-sm font-medium text-white">
                  Autoplay Next Episode
                </p>
                <p className="text-xs text-zinc-500">
                  Show 10-second countdown overlay at episode end
                </p>
              </div>
              <input
                type="checkbox"
                checked={autoplay}
                onChange={(e) => setAutoplay(e.target.checked)}
                className="w-4 h-4 accent-red-600"
              />
            </label>

            <label className="flex items-center justify-between p-3 rounded-xl bg-[#0B0B0F] border border-white/8 cursor-pointer">
              <div>
                <p className="text-sm font-medium text-white">
                  Built-in DNS-over-HTTPS (1.1.1.1 / 8.8.8.8)
                </p>
                <p className="text-xs text-zinc-500">
                  Bypass ISP DNS blocks &amp; auto-rotate provider mirrors in Rust
                </p>
              </div>
              <input
                type="checkbox"
                checked={dohEnabled}
                onChange={(e) => setDohEnabled(e.target.checked)}
                className="w-4 h-4 accent-red-600"
              />
            </label>

            <label className="flex items-center justify-between p-3 rounded-xl bg-[#0B0B0F] border border-white/8 cursor-pointer">
              <div>
                <p className="text-sm font-medium text-white">
                  Always Tunnel Embed Players Through DoH Proxy
                </p>
                <p className="text-xs text-zinc-500">
                  Enable if your ISP blocks embed domains inside the WebView iframe
                </p>
              </div>
              <input
                type="checkbox"
                checked={ispTunnelAlways}
                onChange={(e) => setIspTunnelAlways(e.target.checked)}
                className="w-4 h-4 accent-red-600"
              />
            </label>

            <label className="flex items-center justify-between p-3 rounded-xl bg-[#0B0B0F] border border-white/8 cursor-pointer">
              <div>
                <p className="text-sm font-medium text-white">
                  Hardware Acceleration
                </p>
                <p className="text-xs text-zinc-500">
                  Prefer GPU-accelerated video decoding in WebView
                </p>
              </div>
              <input
                type="checkbox"
                checked={hwAccel}
                onChange={(e) => setHwAccel(e.target.checked)}
                className="w-4 h-4 accent-red-600"
              />
            </label>
          </div>

          {/* Cross-Device Cloud Sync Shortcut */}
          <div className="p-4 rounded-xl bg-[#0B0B0F] border border-white/10 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <p className="text-sm font-semibold text-white flex items-center gap-2">
                <Cloud className="w-4 h-4 text-sky-400 shrink-0" />
                <span>Cloud Sync (PC &amp; Android)</span>
                {isSyncLinked && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      lastSyncError
                        ? "bg-red-500/15 text-red-300 border border-red-500/30"
                        : "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                    }`}
                  >
                    {syncing ? "Syncing..." : lastSyncError ? "Issue" : "Linked"}
                  </span>
                )}
              </p>
              <p className="text-xs text-zinc-500">
                {isSyncLinked
                  ? `Last synced: ${formatRelativeSyncTime(lastSyncedTs)}`
                  : "Pair devices instantly with a QR code or simple word code — no account needed."}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setSettingsOpen(false);
                setSyncOpen(true);
              }}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 text-black text-xs font-bold cursor-pointer shrink-0"
            >
              <QrCode className="w-3.5 h-3.5" />
              <span>{isSyncLinked ? "Manage & QR" : "Set Up Sync"}</span>
            </button>
          </div>

          {/* App Updates & Signed Auto-Updater */}
          <div className="p-4 rounded-xl bg-[#0B0B0F] border border-white/10 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-sm font-semibold text-white">
                  App Updates <span className="text-xs font-mono text-zinc-400">v{appVersion}</span>
                </p>
                <p className="text-xs text-zinc-500">
                  {isAndroidPlatform()
                    ? "Dedicated Android Mobile build — downloads & installs new APKs in one click"
                    : "Signed in-app updates via Tauri Updater (custom or GitHub Releases manifest)"}
                </p>
              </div>
              <button
                type="button"
                onClick={handleCheckUpdates}
                disabled={updateChecking || updateInstalling}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/18 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${updateChecking ? "animate-spin" : ""}`} />
                <span>{updateChecking ? "Checking..." : "Check Updates"}</span>
              </button>
            </div>

            <input
              type="url"
              value={updateManifestUrl}
              onChange={(e) => setUpdateManifestUrl(e.target.value)}
              placeholder="Optional Update Manifest URL (e.g. https://.../latest.json)"
              className="w-full px-3 py-2 rounded-lg bg-[#14141A] border border-white/10 text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-red-500"
            />

            {updateInfo?.available && (
              <div className="flex items-center justify-between gap-3 p-3 rounded-lg bg-emerald-500/12 border border-emerald-500/30">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-emerald-300">
                    Update Available: v{updateInfo.version}
                  </p>
                  {updateInfo.body && (
                    <p className="text-[11px] text-zinc-300 truncate">{updateInfo.body}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleInstallUpdate}
                  disabled={updateInstalling}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-black text-xs font-bold cursor-pointer shrink-0 disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>
                    {updateInstalling
                      ? updateProgress !== null
                        ? `${Math.round(updateProgress)}%`
                        : "Updating..."
                      : "Update Now"}
                  </span>
                </button>
              </div>
            )}

            {updateProgress !== null && updateInstalling && (
              <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full bg-emerald-400 transition-all duration-150"
                  style={{ width: `${Math.max(0, Math.min(100, Math.round(updateProgress)))}%` }}
                />
              </div>
            )}

            {updateStatusMessage && (
              <p className="text-xs text-zinc-400 break-words">{updateStatusMessage}</p>
            )}
          </div>

          {saveError && (
            <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/25 rounded-lg px-3 py-2">
              {saveError}
            </p>
          )}

          <div className="flex items-center justify-between pt-3 border-t border-white/10">
            <button
              type="button"
              onClick={handleClearCache}
              className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-white/6 hover:bg-white/12 text-xs font-medium text-zinc-300 cursor-pointer"
            >
              {cacheCleared ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Caches Cleared</span>
                </>
              ) : (
                <>
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Clear Memory Cache</span>
                </>
              )}
            </button>

            <button
              type="submit"
              disabled={saving}
              className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-sm font-bold transition-colors cursor-pointer disabled:opacity-50"
            >
              {savedToast ? (
                <>
                  <Check className="w-4 h-4" />
                  <span>Saved</span>
                </>
              ) : (
                <>
                  <Save className="w-4 h-4" />
                  <span>{saving ? "Saving..." : "Save Settings"}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
