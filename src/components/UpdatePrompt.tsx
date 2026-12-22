import { ArrowUpCircle, Download, X } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { isAndroidPlatform } from "../lib/androidBridge";

export function UpdatePrompt() {
  const {
    updateInfo,
    dismissedUpdateVersion,
    updateInstalling,
    updateProgress,
    updateStatusMessage,
    playerSession,
    isMobileMiniPlayer,
    isPipMode,
    dismissUpdate,
    installAvailableUpdate,
  } = useAppStore();

  const hiddenByPlayer = Boolean(playerSession && !isMobileMiniPlayer) || isPipMode;
  if (
    hiddenByPlayer ||
    !updateInfo?.available ||
    (updateInfo.version && dismissedUpdateVersion === updateInfo.version)
  ) {
    return null;
  }

  const pct =
    typeof updateProgress === "number" && Number.isFinite(updateProgress)
      ? Math.max(0, Math.min(100, Math.round(updateProgress)))
      : null;

  return (
    <div className="fixed bottom-20 md:bottom-6 left-3 right-3 md:left-auto md:right-6 md:w-[360px] z-[60] rounded-xl bg-[#141414]/96 backdrop-blur-xl border border-[var(--ff-accent)]/35 shadow-2xl shadow-black/70 p-4 space-y-3">
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-lg bg-[var(--ff-accent-soft)] border border-[var(--ff-accent)]/30 flex items-center justify-center shrink-0">
          <ArrowUpCircle className="w-5 h-5 text-[var(--ff-accent)]" />
        </div>
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="text-sm font-semibold text-[#FFFFFF] leading-tight">
            FreeFlix v{updateInfo.version} is available
          </p>
          <p className="text-[11px] text-[#A3A3A3] line-clamp-2">
            {updateStatusMessage ||
              updateInfo.body ||
              (isAndroidPlatform()
                ? "Tap Update Now to download and install the latest APK."
                : "Click Update Now to download, verify, and restart.")}
          </p>
        </div>
        {!updateInstalling && (
          <button
            type="button"
            onClick={dismissUpdate}
            aria-label="Dismiss update notification"
            className="p-1 rounded-lg text-[#737373] hover:text-[#FFFFFF] hover:bg-[#FFFFFF]/[0.08] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {pct !== null && updateInstalling && (
        <div className="space-y-1">
          <div className="h-1 w-full rounded-full bg-[#FFFFFF]/12 overflow-hidden">
            <div
              className="h-full bg-[var(--ff-accent)] transition-all duration-150"
              style={{ width: `${pct}%` }}
            />
          </div>
          <p className="text-[10px] font-mono text-[var(--ff-accent)] text-right tabular-nums">
            {pct}%
          </p>
        </div>
      )}

      <div className="flex items-center justify-end gap-2">
        {!updateInstalling && (
          <button
            type="button"
            onClick={dismissUpdate}
            className="px-3 py-1.5 rounded-lg bg-[#1F1F1F] hover:bg-[#2A2A2A] border border-[var(--ff-border)] text-xs font-medium text-[#A3A3A3] hover:text-[#FFFFFF] cursor-pointer"
          >
            Later
          </button>
        )}
        <button
          type="button"
          onClick={() => installAvailableUpdate()}
          disabled={updateInstalling}
          className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#FFFFFF] hover:bg-[#E5E5E5] text-[#0B0B0B] text-xs font-semibold cursor-pointer disabled:opacity-60"
        >
          <Download className="w-3.5 h-3.5" />
          <span>
            {updateInstalling
              ? pct !== null
                ? `Downloading ${pct}%`
                : "Updating..."
              : "Update Now"}
          </span>
        </button>
      </div>
    </div>
  );
}
