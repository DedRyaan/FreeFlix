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
    <div className="fixed bottom-20 md:bottom-6 left-3 right-3 md:left-auto md:right-6 md:w-[360px] z-[60] rounded-2xl bg-[#16161F]/95 backdrop-blur-xl border border-emerald-500/35 shadow-2xl shadow-black/60 p-4 space-y-3">
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
          <ArrowUpCircle className="w-5 h-5 text-emerald-400" />
        </div>
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="text-sm font-bold text-white leading-tight">
            FreeFlix v{updateInfo.version} is available
          </p>
          <p className="text-[11px] text-zinc-400 line-clamp-2">
            {updateStatusMessage ||
              updateInfo.body ||
              (isAndroidPlatform()
                ? "Tap Update Now to download and install the latest APK in one click."
                : "Click Update Now to download, verify, and restart automatically.")}
          </p>
        </div>
        {!updateInstalling && (
          <button
            type="button"
            onClick={dismissUpdate}
            aria-label="Dismiss update notification"
            className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {pct !== null && updateInstalling && (
        <div className="space-y-1">
          <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full bg-emerald-400 transition-all duration-150"
              style={{ width: `${pct}%` }}
            />
          </div>
          <p className="text-[10px] font-mono text-emerald-300 text-right">{pct}%</p>
        </div>
      )}

      <div className="flex items-center justify-end gap-2">
        {!updateInstalling && (
          <button
            type="button"
            onClick={dismissUpdate}
            className="px-3 py-1.5 rounded-lg bg-white/8 hover:bg-white/14 text-xs font-medium text-zinc-300 cursor-pointer"
          >
            Later
          </button>
        )}
        <button
          type="button"
          onClick={() => installAvailableUpdate()}
          disabled={updateInstalling}
          className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-black text-xs font-bold cursor-pointer disabled:opacity-60"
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
