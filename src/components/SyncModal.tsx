import {
  ArrowLeft,
  Check,
  ClipboardPaste,
  Cloud,
  CloudOff,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Lock,
  QrCode,
  RefreshCw,
  Share2,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Unlink,
  X,
} from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import {
  buildSyncDeepLink,
  extractSyncInfo,
  formatRelativeSyncTime,
  generateMemorableSyncCode,
  isValidOwnerPin,
} from "../lib/syncCode";
import { api } from "../lib/tauri";
import { useAppStore } from "../store/useAppStore";
import { QrScannerView } from "./QrScannerView";

type ModalStep = "home" | "scan" | "create-pin" | "verify-pin";

function pinStrength(pin: string): { label: string; color: string } | null {
  if (!pin) return null;
  if (!/^\d+$/.test(pin)) return { label: "Digits only", color: "text-red-400" };
  if (pin.length < 4) return { label: "Min 4 digits", color: "text-amber-400" };
  if (pin.length < 6) return { label: "Basic (6+ recommended)", color: "text-amber-400" };
  if (/^(\d)\1+$/.test(pin)) return { label: "Avoid repeated digits", color: "text-amber-400" };
  return { label: "Strong", color: "text-[#46D369]" };
}

export function SyncModal() {
  const {
    syncOpen,
    setSyncOpen,
    pendingPairCode,
    setPendingPairCode,
    settings,
    syncing,
    syncLive,
    lastSyncError,
    lastSyncResult,
    syncCloud,
    pairWithCode,
    createEncryptedSync,
    joinEncryptedSync,
    unlinkSync,
    continueWatching,
    watchlist,
    watchHistory,
  } = useAppStore();

  const activeCode = (settings?.sync_code || "").trim();
  const isLinked = activeCode.length >= 12;
  const isEncrypted = isLinked && settings?.sync_encrypted === "true";

  const [step, setStep] = useState<ModalStep>("home");
  const [joinInput, setJoinInput] = useState("");
  const [draftCode, setDraftCode] = useState("");
  const [pinInput, setPinInput] = useState("");
  const [pinConfirm, setPinConfirm] = useState("");
  const [showPin, setShowPin] = useState(false);
  const [checkingCode, setCheckingCode] = useState(false);

  const [revealCode, setRevealCode] = useState(true);
  const [copiedMode, setCopiedMode] = useState<"code" | "link" | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [showQr, setShowQr] = useState(true);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [customUrl, setCustomUrl] = useState("");
  const [customKey, setCustomKey] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!syncOpen) {
      setStep("home");
      return;
    }
    setLocalError(null);
    setConfirmUnlink(false);
    setCopiedMode(null);
    setPinInput("");
    setPinConfirm("");
    setShowPin(false);
    setCustomUrl(settings?.sync_supabase_url || "");
    setCustomKey(settings?.sync_supabase_key || "");
    setShowAdvanced(Boolean(settings?.sync_supabase_url || settings?.sync_supabase_key));
    if (pendingPairCode) {
      setDraftCode(pendingPairCode);
      setStep("verify-pin");
    } else {
      setStep("home");
    }
  }, [syncOpen, pendingPairCode, settings?.sync_supabase_url, settings?.sync_supabase_key]);

  useEffect(() => {
    if (!syncOpen || !isLinked) {
      setQrDataUrl("");
      return;
    }
    let cancelled = false;
    // QR / deep link NEVER contains the owner PIN — only the group code & version flag.
    QRCode.toDataURL(buildSyncDeepLink(activeCode, isEncrypted), {
      width: 220,
      margin: 2,
      color: { dark: "#0B0B0B", light: "#FFFFFF" },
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
  }, [syncOpen, isLinked, activeCode, isEncrypted]);

  useEffect(() => {
    if (!syncOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPendingPairCode(null);
        setSyncOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [syncOpen, setSyncOpen, setPendingPairCode]);

  if (!syncOpen) return null;

  const lastSyncedTs = Number(settings?.sync_last_at || 0);
  const canShare =
    typeof navigator !== "undefined" && typeof navigator.share === "function";
  const pairingLink = buildSyncDeepLink(activeCode, isEncrypted);

  const closeModal = () => {
    setPendingPairCode(null);
    setSyncOpen(false);
  };

  const copyText = (text: string, mode: "code" | "link") => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedMode(mode);
    window.setTimeout(() => setCopiedMode((m) => (m === mode ? null : m)), 2000);
  };

  const beginCreateEncrypted = () => {
    setLocalError(null);
    setDraftCode(generateMemorableSyncCode());
    setPinInput("");
    setPinConfirm("");
    setShowPin(false);
    setStep("create-pin");
  };

  const handleConfirmCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    const pin = pinInput.trim();
    if (!isValidOwnerPin(pin)) {
      setLocalError("Choose a numeric Owner PIN between 4 and 12 digits.");
      return;
    }
    if (pin !== pinConfirm.trim()) {
      setLocalError("PINs do not match. Re-enter to confirm.");
      return;
    }
    const ok = await createEncryptedSync(draftCode, pin, customUrl, customKey);
    if (ok) {
      setPinInput("");
      setPinConfirm("");
      setRevealCode(true);
      setShowQr(true);
      setStep("home");
    }
  };

  const proceedWithIncomingCode = async (raw: string) => {
    setLocalError(null);
    const { code, isEncryptedHint } = extractSyncInfo(raw);
    if (code.length < 12 || code.length > 128) {
      setLocalError("Enter a valid Sync Code (12–128 characters) or pairing link.");
      return;
    }

    setCheckingCode(true);
    try {
      const status = await api
        .syncCheckVaultStatus(code, customUrl, customKey)
        .catch(() => null);

      if (status?.exists || isEncryptedHint) {
        if (status?.lockedUntil && status.lockedUntil > Math.floor(Date.now() / 1000)) {
          const mins = Math.max(1, Math.ceil((status.lockedUntil - Math.floor(Date.now() / 1000)) / 60));
          setLocalError(`Too many wrong PIN attempts. Locked for about ${mins} min.`);
        }
        setDraftCode(code);
        setPinInput("");
        setShowPin(false);
        setStep("verify-pin");
        return;
      }

      // Legacy v1 sync group (no encrypted vault exists yet)
      const ok = await pairWithCode(code, customUrl, customKey);
      if (ok) {
        setJoinInput("");
        setRevealCode(true);
        setStep("home");
      }
    } finally {
      setCheckingCode(false);
    }
  };

  const handleJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await proceedWithIncomingCode(joinInput);
  };

  const handleConfirmJoinPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    const pin = pinInput.trim();
    if (!isValidOwnerPin(pin)) {
      setLocalError("Enter the 4–12 digit Owner PIN for this sync group.");
      return;
    }
    const ok = await joinEncryptedSync(draftCode, pin, customUrl, customKey);
    if (ok) {
      setPinInput("");
      setJoinInput("");
      setPendingPairCode(null);
      setRevealCode(true);
      setShowQr(true);
      setStep("home");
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
      copyText(pairingLink, "link");
      return;
    }
    try {
      await navigator.share({
        title: "FreeFlix Cloud Sync",
        text: isEncrypted
          ? `Link your FreeFlix device with code: ${activeCode} (you'll be asked for the Owner PIN inside the app).`
          : `Link your FreeFlix device with code: ${activeCode}`,
        url: pairingLink,
      });
    } catch {
      // User canceled share sheet
    }
  };

  const errText = localError || lastSyncError;
  const strength = pinStrength(pinInput);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/82 backdrop-blur-md flex items-center justify-center p-3 sm:p-4"
      onClick={closeModal}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Sync Across Devices"
        className="w-full max-w-lg max-h-[92vh] flex flex-col bg-[#141414] border border-white/14 rounded-xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center border shrink-0 ${
                isLinked
                  ? lastSyncError
                    ? "bg-red-500/15 border-red-500/35 text-red-400"
                    : "bg-[#46D369]/15 border-[#46D369]/30 text-[#46D369]"
                  : "bg-[#E50914]/15 border-[#E50914]/30 text-[#E50914]"
              }`}
            >
              {syncing || checkingCode ? (
                <RefreshCw className="w-4.5 h-4.5 animate-spin" />
              ) : isLinked && lastSyncError ? (
                <CloudOff className="w-4.5 h-4.5" />
              ) : isEncrypted || step === "create-pin" || step === "verify-pin" ? (
                <ShieldCheck className="w-4.5 h-4.5" />
              ) : (
                <Cloud className="w-4.5 h-4.5" />
              )}
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-bold text-white leading-tight truncate">
                {step === "create-pin"
                  ? "Set Owner PIN"
                  : step === "verify-pin"
                  ? "Verify Owner PIN"
                  : "Sync Across Devices"}
              </h2>
              <p className="text-[11px] text-[#A3A3A3] truncate">
                {step === "create-pin" || step === "verify-pin"
                  ? "AES-256-GCM end-to-end encrypted"
                  : isEncrypted
                  ? "Encrypted • PIN verified • PC, Android & more"
                  : "No account needed • PC, Android & more"}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={closeModal}
            aria-label="Close sync dialog"
            className="p-1.5 rounded-lg text-[#A3A3A3] hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 overflow-y-auto">
          {step === "scan" ? (
            <QrScannerView
              onCancel={() => setStep("home")}
              onDetected={(rawCode) => {
                setStep("home");
                proceedWithIncomingCode(rawCode);
              }}
            />
          ) : step === "create-pin" ? (
            <form onSubmit={handleConfirmCreate} className="space-y-4">
              <button
                type="button"
                onClick={() => {
                  setLocalError(null);
                  setStep("home");
                }}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#A3A3A3] hover:text-white cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>

              <div className="p-3.5 rounded-xl bg-[#0B0B0B] border border-white/10 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] uppercase tracking-wider font-semibold text-[#A3A3A3]">
                    New Sync Code
                  </span>
                  <button
                    type="button"
                    onClick={() => setDraftCode(generateMemorableSyncCode())}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[#E50914] hover:text-[#F40612] cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Regenerate</span>
                  </button>
                </div>
                <p className="font-mono text-sm font-semibold text-white tracking-wide break-all">
                  {draftCode}
                </p>
              </div>

              <div className="space-y-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <label htmlFor="ff-create-pin" className="font-semibold text-[#D4D4D4]">
                      Create Owner PIN (4–12 digits)
                    </label>
                    {strength && (
                      <span className={`text-[11px] font-medium ${strength.color}`}>
                        {strength.label}
                      </span>
                    )}
                  </div>
                  <div className="relative flex items-center">
                    <input
                      id="ff-create-pin"
                      type={showPin ? "text" : "password"}
                      inputMode="numeric"
                      autoComplete="new-password"
                      maxLength={12}
                      value={pinInput}
                      onChange={(e) => setPinInput(e.target.value.replace(/\D/g, ""))}
                      placeholder="e.g. 482910"
                      className="w-full pl-3.5 pr-10 py-2.5 rounded-xl bg-[#0B0B0B] border border-white/18 text-sm font-mono tracking-[0.2em] text-white placeholder-[#595959] focus:outline-none focus:border-[#E50914]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPin((v) => !v)}
                      aria-label={showPin ? "Hide PIN" : "Show PIN"}
                      className="absolute right-2.5 p-1 text-[#737373] hover:text-white cursor-pointer"
                    >
                      {showPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="ff-create-pin-confirm" className="block text-xs font-semibold text-[#D4D4D4]">
                    Confirm Owner PIN
                  </label>
                  <input
                    id="ff-create-pin-confirm"
                    type={showPin ? "text" : "password"}
                    inputMode="numeric"
                    autoComplete="new-password"
                    maxLength={12}
                    value={pinConfirm}
                    onChange={(e) => setPinConfirm(e.target.value.replace(/\D/g, ""))}
                    placeholder="Re-enter your PIN"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#0B0B0B] border border-white/18 text-sm font-mono tracking-[0.2em] text-white placeholder-[#595959] focus:outline-none focus:border-[#E50914]"
                  />
                </div>
              </div>

              <div className="p-3 rounded-xl bg-[#46D369]/8 border border-[#46D369]/25 flex items-start gap-2.5 text-[11px] text-[#D4D4D4] leading-relaxed">
                <Lock className="w-4 h-4 text-[#46D369] shrink-0 mt-0.5" />
                <span>
                  Your watch history, progress &amp; list are encrypted with{" "}
                  <strong className="text-white">AES-256-GCM</strong> before leaving this device.
                  The PIN is <strong className="text-white">never</strong> stored in the QR code,
                  pairing link, or server — don&apos;t forget it, it can&apos;t be recovered.
                </span>
              </div>

              <button
                type="submit"
                disabled={syncing || pinInput.length < 4 || pinConfirm.length < 4}
                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#E50914] hover:bg-[#F40612] text-white font-bold text-sm transition-colors cursor-pointer disabled:opacity-45"
              >
                {syncing ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Encrypting &amp; creating vault...</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-4 h-4" />
                    <span>Create Encrypted Code &amp; QR</span>
                  </>
                )}
              </button>
            </form>
          ) : step === "verify-pin" ? (
            <form onSubmit={handleConfirmJoinPin} className="space-y-4">
              <button
                type="button"
                onClick={() => {
                  setPendingPairCode(null);
                  setLocalError(null);
                  setStep("home");
                }}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#A3A3A3] hover:text-white cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>

              <div className="p-3.5 rounded-xl bg-[#0B0B0B] border border-white/10 space-y-1">
                <p className="text-[11px] uppercase tracking-wider font-semibold text-[#A3A3A3] flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-[#E50914]" />
                  Encrypted Sync Group Found
                </p>
                <p className="font-mono text-sm font-semibold text-white tracking-wide break-all">
                  {draftCode}
                </p>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="ff-verify-pin" className="block text-xs font-semibold text-[#D4D4D4]">
                  Enter Owner PIN to verify &amp; decrypt
                </label>
                <div className="relative flex items-center">
                  <input
                    id="ff-verify-pin"
                    type={showPin ? "text" : "password"}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={12}
                    autoFocus
                    value={pinInput}
                    onChange={(e) => setPinInput(e.target.value.replace(/\D/g, ""))}
                    placeholder="Enter Owner PIN"
                    className="w-full pl-3.5 pr-10 py-2.5 rounded-xl bg-[#0B0B0B] border border-white/18 text-sm font-mono tracking-[0.2em] text-white placeholder-[#595959] focus:outline-none focus:border-[#E50914]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPin((v) => !v)}
                    aria-label={showPin ? "Hide PIN" : "Show PIN"}
                    className="absolute right-2.5 p-1 text-[#737373] hover:text-white cursor-pointer"
                  >
                    {showPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="text-[11px] text-[#737373]">
                  5 wrong attempts temporarily lock this sync group for 15 minutes.
                </p>
              </div>

              <button
                type="submit"
                disabled={syncing || pinInput.length < 4}
                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#E50914] hover:bg-[#F40612] text-white font-bold text-sm transition-colors cursor-pointer disabled:opacity-45"
              >
                {syncing ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Verifying PIN &amp; decrypting...</span>
                  </>
                ) : (
                  <>
                    <KeyRound className="w-4 h-4" />
                    <span>Verify PIN &amp; Link Device</span>
                  </>
                )}
              </button>
            </form>
          ) : !isLinked ? (
            <>
              {/* Step 1: Scan QR from other device */}
              <div className="p-4 rounded-xl bg-[#0B0B0B] border border-[#E50914]/35 space-y-3">
                <div className="space-y-1">
                  <p className="text-sm font-bold text-white flex items-center gap-2">
                    <QrCode className="w-4 h-4 text-[#E50914]" />
                    Already synced on another device?
                  </p>
                  <p className="text-xs text-[#A3A3A3] leading-relaxed">
                    Scan the QR code in FreeFlix&apos;s <span className="text-white font-medium">Sync</span> menu, then enter your Owner PIN to verify &amp; decrypt.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setLocalError(null);
                    setStep("scan");
                  }}
                  disabled={syncing || checkingCode}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white hover:bg-[#E5E5E5] text-[#0B0B0B] font-bold text-sm transition-colors cursor-pointer disabled:opacity-60"
                >
                  <QrCode className="w-4 h-4" />
                  <span>Scan QR Code</span>
                </button>
              </div>

              {/* Step 2: First device -> always requires Owner PIN + E2EE */}
              <button
                type="button"
                onClick={beginCreateEncrypted}
                disabled={syncing || checkingCode}
                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#E50914] hover:bg-[#F40612] text-white font-semibold text-sm transition-colors cursor-pointer disabled:opacity-60"
              >
                <Sparkles className="w-4 h-4" />
                <span>Create Protected Code &amp; QR (Set PIN)</span>
              </button>

              <div className="flex items-center gap-3 text-[11px] uppercase tracking-wider text-[#737373]">
                <span className="h-px flex-1 bg-white/10" />
                <span>or enter a code manually</span>
                <span className="h-px flex-1 bg-white/10" />
              </div>

              {/* Step 3: Manual code / link */}
              <form onSubmit={handleJoinSubmit} className="space-y-3">
                <label className="text-xs font-semibold text-[#D4D4D4] flex items-center gap-1.5">
                  <Smartphone className="w-3.5 h-3.5 text-[#A3A3A3]" />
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
                    className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-[#0B0B0B] border border-white/18 text-sm font-mono text-white placeholder-[#595959] focus:outline-none focus:border-[#E50914]"
                  />
                  <button
                    type="button"
                    onClick={handlePaste}
                    className="flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-white/8 hover:bg-white/15 border border-white/10 text-xs font-semibold text-[#F0F0F0] cursor-pointer shrink-0"
                    title="Paste from clipboard"
                  >
                    <ClipboardPaste className="w-4 h-4" />
                    <span className="hidden sm:inline">Paste</span>
                  </button>
                </div>
                <button
                  type="submit"
                  disabled={syncing || checkingCode || !joinInput.trim()}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/18 border border-white/12 text-white font-semibold text-sm transition-colors cursor-pointer disabled:opacity-45"
                >
                  {checkingCode ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <Link2 className="w-4 h-4" />
                  )}
                  <span>{checkingCode ? "Checking..." : "Continue"}</span>
                </button>
              </form>
            </>
          ) : (
            <>
              {/* Connected status + counts */}
              <div className="p-3.5 rounded-xl bg-[#0B0B0B] border border-white/10 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                        syncing
                          ? "bg-[#E50914] animate-pulse"
                          : lastSyncError
                          ? "bg-red-500"
                          : "bg-[#46D369]"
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
                  <span className="text-[11px] text-[#A3A3A3] whitespace-nowrap shrink-0">
                    {formatRelativeSyncTime(lastSyncedTs)}
                  </span>
                </div>

                {/* Security badge */}
                {isEncrypted ? (
                  <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-[#46D369]/10 border border-[#46D369]/25 text-[11px] font-medium text-[#86EFAC]">
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>End-to-end encrypted (AES-256-GCM) • Owner PIN required</span>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-200">
                    <span>Legacy unencrypted code — no PIN required yet.</span>
                    <button
                      type="button"
                      onClick={beginCreateEncrypted}
                      className="px-2.5 py-1 rounded-md bg-white text-[#0B0B0B] font-bold text-[10px] hover:bg-[#E5E5E5] shrink-0 cursor-pointer"
                    >
                      Protect with PIN
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg bg-white/5 py-2">
                    <p className="text-base font-bold text-white leading-none tabular-nums">
                      {continueWatching.length}
                    </p>
                    <p className="text-[10px] text-[#A3A3A3] mt-1">Continue</p>
                  </div>
                  <div className="rounded-lg bg-white/5 py-2">
                    <p className="text-base font-bold text-white leading-none tabular-nums">
                      {watchlist.length}
                    </p>
                    <p className="text-[10px] text-[#A3A3A3] mt-1">My List</p>
                  </div>
                  <div className="rounded-lg bg-white/5 py-2">
                    <p className="text-base font-bold text-white leading-none tabular-nums">
                      {watchHistory.length}
                    </p>
                    <p className="text-[10px] text-[#A3A3A3] mt-1">History</p>
                  </div>
                </div>
              </div>

              {/* QR Code pairing card */}
              <div className="p-4 rounded-xl bg-[#0B0B0B] border border-white/10 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-bold uppercase tracking-wider text-[#D4D4D4] flex items-center gap-1.5">
                    <QrCode className="w-4 h-4 text-[#E50914]" />
                    Link Another Device
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowQr((v) => !v)}
                    className="text-[11px] font-medium text-[#E50914] hover:text-[#F40612] cursor-pointer"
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
                      <p className="text-xs text-[#A3A3A3] leading-relaxed">
                        {isEncrypted ? (
                          <>
                            Your PIN is <strong className="text-white">not</strong> inside this QR.
                            After scanning, enter your Owner PIN on the new device to verify and unlock.
                          </>
                        ) : (
                          <>
                            Open FreeFlix on your phone → tap{" "}
                            <span className="text-white font-medium">Sync</span> →{" "}
                            <span className="text-[#F40612] font-medium">Scan QR Code</span> to link.
                          </>
                        )}
                      </p>
                    </div>
                  </div>
                )}

                {/* Readable code box */}
                <div className="space-y-2 pt-1">
                  <div className="w-full px-3.5 py-2.5 rounded-xl bg-[#141414] border border-white/10 font-mono text-xs sm:text-sm text-white text-center tracking-wide break-all select-all">
                    {revealCode ? activeCode : "•".repeat(Math.min(activeCode.length, 22))}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setRevealCode((v) => !v)}
                      className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-white/8 hover:bg-white/15 text-xs font-medium text-[#F0F0F0] cursor-pointer shrink-0"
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
                          <Check className="w-3.5 h-3.5 text-[#46D369]" />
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
                    onClick={() => copyText(pairingLink, "link")}
                    className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-white/6 hover:bg-white/12 border border-white/10 text-xs font-medium text-[#F0F0F0] cursor-pointer"
                  >
                    {copiedMode === "link" ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#46D369]" />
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
                      className="flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/6 hover:bg-white/12 border border-white/10 text-xs font-medium text-[#F0F0F0] cursor-pointer"
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      <span>Share</span>
                    </button>
                  )}
                </div>
              </div>

              {lastSyncResult && !errText && (
                <p className="text-[11px] text-[#46D369] text-center">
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
                    className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium text-[#A3A3A3] hover:text-red-300 hover:bg-[#F40612]/10 cursor-pointer"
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
                      className="px-3 py-2 rounded-xl bg-[#E50914] hover:bg-[#F40612] text-xs font-bold text-white cursor-pointer"
                    >
                      Confirm unlink
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmUnlink(false)}
                      className="px-2.5 py-2 rounded-xl text-xs text-[#A3A3A3] hover:text-white cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => syncCloud(true, true)}
                  disabled={syncing}
                  className="flex items-center gap-2 px-4 py-2 rounded-xl bg-white hover:bg-[#E5E5E5] text-[#0B0B0B] text-xs font-bold cursor-pointer disabled:opacity-60"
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
          {step === "home" && (
            <div className="pt-1 border-t border-white/10">
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="text-[11px] text-[#737373] hover:text-[#D4D4D4] cursor-pointer"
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
                    className="px-3 py-2 rounded-lg bg-[#0B0B0B] border border-white/12 text-xs text-white placeholder-[#595959] focus:outline-none focus:border-[#E50914]"
                  />
                  <input
                    type="password"
                    value={customKey}
                    onChange={(e) => setCustomKey(e.target.value)}
                    placeholder="Publishable / anon key"
                    className="px-3 py-2 rounded-lg bg-[#0B0B0B] border border-white/12 text-xs text-white placeholder-[#595959] focus:outline-none focus:border-[#E50914]"
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
