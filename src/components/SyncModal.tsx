import {
  Check,
  ClipboardPaste,
  Cloud,
  CloudOff,
  Copy,
  Eye,
  EyeOff,
  Link2,
  QrCode,
  RefreshCw,
  Share2,
  Smartphone,
  Sparkles,
  Unlink,
  X,
} from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import {
  buildSyncDeepLink,
  formatRelativeSyncTime,
  generateMemorableSyncCode,
} from "../lib/syncCode";
import { useAppStore } from "../store/useAppStore";
import { QrScannerView } from "./QrScannerView";

export function SyncModal() {
  const {
    syncOpen,
    setSyncOpen,
    settings,
    syncing,
    syncLive,
    lastSyncError,
    lastSyncResult,
    syncCloud,
    pairWithCode,
    unlinkSync,
    continueWatching,
    watchlist,
    watchHistory,
  } = useAppStore();

  const activeCode = (settings?.sync_code || "").trim();
  const isLinked = activeCode.length >= 12;

  const [joinInput, setJoinInput] = useState("");
  const [revealCode, setRevealCode] = useState(true);
  const [copiedMode, setCopiedMode] = useState<"code" | "link" | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [showQr, setShowQr] = useState(true);
  const [scanningQr, setScanningQr] = useState(false);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [customUrl, setCustomUrl] = useState("");
  const [customKey, setCustomKey] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!syncOpen) {
      setScanningQr(false);
      return;
    }
    setLocalError(null);
    setConfirmUnlink(false);
    setCopiedMode(null);
    setScanningQr(false);
    setCustomUrl(settings?.sync_supabase_url || "");
    setCustomKey(settings?.sync_supabase_key || "");
    setShowAdvanced(Boolean(settings?.sync_supabase_url || settings?.sync_supabase_key));
  }, [syncOpen, settings?.sync_supabase_url, settings?.sync_supabase_key]);

  useEffect(() => {
    if (!syncOpen || !isLinked) {
      setQrDataUrl("");
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(buildSyncDeepLink(activeCode), {
      width: 220,
      margin: 2,
      color: { dark: "#0B0B0F", light: "#FFFFFF" },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl("");
      });
    return () => {
      cancelled = true;
    };
  }, [syncOpen, isLinked, activeCode]);

  useEffect(() => {
    if (!syncOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSyncOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [syncOpen, setSyncOpen]);

  if (!syncOpen) return null;

  const lastSyncedTs = Number(settings?.sync_last_at || 0);
  const canShare =
    typeof navigator !== "undefined" && typeof navigator.share === "function";

  const copyText = (text: string, mode: "code" | "link") => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedMode(mode);
    window.setTimeout(() => setCopiedMode((m) => (m === mode ? null : m)), 2000);
  };

  const handleCreateSync = async () => {
    setLocalError(null);
    const freshCode = generateMemorableSyncCode();
    const ok = await pairWithCode(freshCode, customUrl, customKey);
    if (ok) {
      setRevealCode(true);
      setShowQr(true);
    }
  };

  const handleJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    const ok = await pairWithCode(joinInput, customUrl, customKey);
    if (ok) {
      setJoinInput("");
      setRevealCode(true);
    }
  };

  const handlePaste = async () => {
    setLocalError(null);
    try {
      const txt = await navigator.clipboard.readText();
      if (txt.trim()) {
        setJoinInput(txt.trim());
      } else {
        setLocalError("Clipboard is empty.");
      }
    } catch {
      setLocalError("Tap the box and paste directly.");
    }
  };

  const handleShareLink = async () => {
    if (!canShare) {
      copyText(buildSyncDeepLink(activeCode), "link");
      return;
    }
    try {
      await navigator.share({
        title: "FreeFlix Cloud Sync",
        text: `Link your FreeFlix device with code: ${activeCode}`,
        url: buildSyncDeepLink(activeCode),
      });
    } catch {
      // User canceled share sheet
    }
  };

  const errText = localError || lastSyncError;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-3 sm:p-4"
      onClick={() => setSyncOpen(false)}
    >
      <div
        className="w-full max-w-lg max-h-[92vh] flex flex-col bg-[#14141A] border border-white/12 rounded-2xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center border ${
                isLinked
                  ? lastSyncError
                    ? "bg-red-500/15 border-red-500/35 text-red-400"
                    : "bg-emerald-500/15 border-emerald-500/35 text-emerald-400"
                  : "bg-sky-500/15 border-sky-500/35 text-sky-400"
              }`}
            >
              {syncing ? (
                <RefreshCw className="w-4.5 h-4.5 animate-spin" />
              ) : isLinked && lastSyncError ? (
                <CloudOff className="w-4.5 h-4.5" />
              ) : (
                <Cloud className="w-4.5 h-4.5" />
              )}
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-bold text-white leading-tight">
                Sync Across Devices
              </h2>
              <p className="text-[11px] text-zinc-400">
                No account needed • PC, Android &amp; more
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setSyncOpen(false)}
            aria-label="Close sync dialog"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5 overflow-y-auto">
          {scanningQr ? (
            <QrScannerView
              onCancel={() => setScanningQr(false)}
              onDetected={async (code) => {
                setScanningQr(false);
                setLocalError(null);
                const ok = await pairWithCode(code, customUrl, customKey);
                if (ok) {
                  setRevealCode(true);
                  setShowQr(true);
                }
              }}
            />
          ) : !isLinked ? (
            <>
              {/* Step 1: Scan QR from other device (easiest on phone!) */}
              <div className="p-4 rounded-2xl bg-gradient-to-br from-sky-500/14 via-[#11131B] to-[#0B0B0F] border border-sky-500/30 space-y-3">
                <div className="space-y-1">
                  <p className="text-sm font-bold text-white flex items-center gap-2">
                    <QrCode className="w-4 h-4 text-sky-400" />
                    Already synced on another device?
                  </p>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    Scan the QR code shown inside FreeFlix&apos;s <span className="text-white font-medium">Sync</span> menu on your PC or other phone.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setLocalError(null);
                    setScanningQr(true);
                  }}
                  disabled={syncing}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-black font-bold text-sm transition-colors cursor-pointer disabled:opacity-60"
                >
                  <QrCode className="w-4 h-4" />
                  <span>Scan QR Code</span>
                </button>
              </div>

              {/* Step 2: Or start sync on this device */}
              <button
                type="button"
                onClick={handleCreateSync}
                disabled={syncing}
                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white/8 hover:bg-white/15 border border-white/12 text-white font-semibold text-sm transition-colors cursor-pointer disabled:opacity-60"
              >
                {syncing ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin text-sky-400" />
                    <span>Setting up sync...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4 text-amber-400" />
                    <span>First Device? Create Code &amp; QR</span>
                  </>
                )}
              </button>

              <div className="flex items-center gap-3 text-[11px] uppercase tracking-wider text-zinc-500">
                <span className="h-px flex-1 bg-white/10" />
                <span>or enter a code manually</span>
                <span className="h-px flex-1 bg-white/10" />
              </div>

              {/* Step 3: Manual code / link */}
              <form onSubmit={handleJoinSubmit} className="space-y-3">
                <label className="text-xs font-semibold text-zinc-300 flex items-center gap-1.5">
                  <Smartphone className="w-3.5 h-3.5 text-zinc-400" />
                  Enter Sync Code or paste link
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={joinInput}
                    onChange={(e) => setJoinInput(e.target.value)}
                    placeholder="maple-cloud-orbit-742"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-[#0B0B0F] border border-white/15 text-sm font-mono text-white placeholder-zinc-600 focus:outline-none focus:border-sky-500"
                  />
                  <button
                    type="button"
                    onClick={handlePaste}
                    className="flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-white/8 hover:bg-white/15 border border-white/10 text-xs font-semibold text-zinc-200 cursor-pointer shrink-0"
                    title="Paste from clipboard"
                  >
                    <ClipboardPaste className="w-4 h-4" />
                    <span className="hidden sm:inline">Paste</span>
                  </button>
                </div>
                <button
                  type="submit"
                  disabled={syncing || !joinInput.trim()}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white hover:bg-zinc-200 text-black font-bold text-sm transition-colors cursor-pointer disabled:opacity-45"
                >
                  <Link2 className="w-4 h-4" />
                  <span>{syncing ? "Linking..." : "Link & Sync Now"}</span>
                </button>
              </form>
            </>
          ) : (
            <>
              {/* Connected status + counts */}
              <div className="p-3.5 rounded-xl bg-[#0B0B0F] border border-white/10 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                        syncing
                          ? "bg-sky-400 animate-pulse"
                          : lastSyncError
                          ? "bg-red-500"
                          : "bg-emerald-400"
                      }`}
                    />
                    <span className="text-sm font-semibold text-white truncate">
                      {syncing
                        ? "Syncing now..."
                        : lastSyncError
                        ? "Sync issue"
                        : syncLive
                        ? "Live instant sync active"
                        : "Connected & auto-syncing"}
                    </span>
                  </div>
                  <span className="text-[11px] text-zinc-400 whitespace-nowrap shrink-0">
                    {formatRelativeSyncTime(lastSyncedTs)}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg bg-white/5 py-2">
                    <p className="text-base font-bold text-white leading-none">
                      {continueWatching.length}
                    </p>
                    <p className="text-[10px] text-zinc-400 mt-1">Continue</p>
                  </div>
                  <div className="rounded-lg bg-white/5 py-2">
                    <p className="text-base font-bold text-white leading-none">
                      {watchlist.length}
                    </p>
                    <p className="text-[10px] text-zinc-400 mt-1">My List</p>
                  </div>
                  <div className="rounded-lg bg-white/5 py-2">
                    <p className="text-base font-bold text-white leading-none">
                      {watchHistory.length}
                    </p>
                    <p className="text-[10px] text-zinc-400 mt-1">History</p>
                  </div>
                </div>
              </div>

              {/* QR Code pairing card */}
              <div className="p-4 rounded-2xl bg-[#0B0B0F] border border-white/10 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-bold uppercase tracking-wider text-zinc-300 flex items-center gap-1.5">
                    <QrCode className="w-4 h-4 text-sky-400" />
                    Link Another Device
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowQr((v) => !v)}
                    className="text-[11px] font-medium text-sky-400 hover:text-sky-300 cursor-pointer"
                  >
                    {showQr ? "Hide QR" : "Show QR"}
                  </button>
                </div>

                {showQr && qrDataUrl && (
                  <div className="flex flex-col sm:flex-row items-center gap-4 pt-1">
                    <div className="p-2 bg-white rounded-xl shrink-0 shadow-lg">
                      <img
                        src={qrDataUrl}
                        alt="FreeFlix sync QR code"
                        className="w-36 h-36 sm:w-32 sm:h-32 block"
                      />
                    </div>
                    <div className="text-center sm:text-left space-y-1.5">
                      <p className="text-sm font-semibold text-white">
                        Scan inside FreeFlix
                      </p>
                      <p className="text-xs text-zinc-400 leading-relaxed">
                        Open FreeFlix on your phone → tap{" "}
                        <span className="text-white font-medium">Sync</span> →{" "}
                        <span className="text-sky-300 font-medium">Scan QR Code</span>{" "}
                        to link instantly.
                      </p>
                    </div>
                  </div>
                )}

                {/* Readable code box */}
                <div className="space-y-2 pt-1">
                  <div className="w-full px-3.5 py-2.5 rounded-xl bg-[#14141A] border border-white/10 font-mono text-xs sm:text-sm text-white text-center tracking-wide break-all select-all">
                    {revealCode ? activeCode : "•".repeat(Math.min(activeCode.length, 22))}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setRevealCode((v) => !v)}
                      className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-white/8 hover:bg-white/15 text-xs font-medium text-zinc-200 cursor-pointer shrink-0"
                      title={revealCode ? "Hide code" : "Show code"}
                    >
                      {revealCode ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      <span>{revealCode ? "Hide" : "Show"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => copyText(activeCode, "code")}
                      className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-white/10 hover:bg-white/18 text-xs font-semibold text-white cursor-pointer"
                    >
                      {copiedMode === "code" ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                          <span>Code copied!</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy Code</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => copyText(buildSyncDeepLink(activeCode), "link")}
                    className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-white/6 hover:bg-white/12 border border-white/8 text-xs font-medium text-zinc-200 cursor-pointer"
                  >
                    {copiedMode === "link" ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Link copied!</span>
                      </>
                    ) : (
                      <>
                        <Link2 className="w-3.5 h-3.5" />
                        <span>Copy Pairing Link</span>
                      </>
                    )}
                  </button>
                  {canShare && (
                    <button
                      type="button"
                      onClick={handleShareLink}
                      className="flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/6 hover:bg-white/12 border border-white/8 text-xs font-medium text-zinc-200 cursor-pointer"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      <span>Share</span>
                    </button>
                  )}
                </div>
              </div>

              {lastSyncResult && !errText && (
                <p className="text-[11px] text-emerald-400 text-center">
                  Last run: uploaded{" "}
                  {lastSyncResult.pushedProgress +
                    lastSyncResult.pushedWatchlist +
                    lastSyncResult.pushedHistory}{" "}
                  • pulled{" "}
                  {lastSyncResult.pulledProgress +
                    lastSyncResult.pulledWatchlist +
                    lastSyncResult.pulledHistory}{" "}
                  updates
                </p>
              )}

              {/* Actions */}
              <div className="flex items-center justify-between gap-3 pt-1">
                {!confirmUnlink ? (
                  <button
                    type="button"
                    onClick={() => setConfirmUnlink(true)}
                    className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium text-zinc-400 hover:text-red-300 hover:bg-red-500/10 cursor-pointer"
                  >
                    <Unlink className="w-3.5 h-3.5" />
                    <span>Unlink device</span>
                  </button>
                ) : (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        unlinkSync();
                        setConfirmUnlink(false);
                      }}
                      className="px-3 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-xs font-bold text-white cursor-pointer"
                    >
                      Confirm unlink
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmUnlink(false)}
                      className="px-2.5 py-2 rounded-xl text-xs text-zinc-400 hover:text-white cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => syncCloud(true, true)}
                  disabled={syncing}
                  className="flex items-center gap-2 px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-black text-xs font-bold cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
                  <span>{syncing ? "Syncing..." : "Sync Now"}</span>
                </button>
              </div>
            </>
          )}

          {errText && (
            <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/25 rounded-xl px-3 py-2 break-words">
              {errText}
            </p>
          )}

          {/* Subtle advanced section */}
          <div className="pt-1 border-t border-white/8">
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="text-[11px] text-zinc-500 hover:text-zinc-300 cursor-pointer"
            >
              {showAdvanced ? "Hide self-hosted Supabase options" : "Advanced: custom Supabase backend"}
            </button>
            {showAdvanced && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-2.5">
                <input
                  type="url"
                  value={customUrl}
                  onChange={(e) => setCustomUrl(e.target.value)}
                  placeholder="Custom Supabase URL"
                  className="px-3 py-2 rounded-lg bg-[#0B0B0F] border border-white/10 text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-sky-500"
                />
                <input
                  type="password"
                  value={customKey}
                  onChange={(e) => setCustomKey(e.target.value)}
                  placeholder="Publishable / anon key"
                  className="px-3 py-2 rounded-lg bg-[#0B0B0F] border border-white/10 text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-sky-500"
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
