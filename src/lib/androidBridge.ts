export interface FreeFlixAndroidBridge {
  isAndroid?: () => boolean;
  supportsPip?: () => boolean;
  enterPipMode?: (aspectWidth: number, aspectHeight: number) => boolean;
  setPlaybackState?: (playing: boolean, aspectWidth: number, aspectHeight: number) => void;
  enterFullscreenLandscape?: () => void;
  enterPortraitPlayer?: () => void;
  exitFullscreenToBrowse?: () => void;
  exitPlayer?: () => void;
  finishApp?: () => void;
  openExternalUrl?: (url: string) => void;
  getMediaVolume?: () => number;
  setMediaVolume?: (level: number) => number;
  getScreenBrightness?: () => number;
  setScreenBrightness?: (level: number) => number;
  setIspBypassEnabled?: (enabled: boolean) => void;
  downloadAndInstallApk?: (url: string) => boolean;
  consumePendingSyncCode?: () => string;
}

declare const __FREEFLIX_ANDROID_BUILD__: boolean | undefined;

declare global {
  interface Window {
    FreeFlixAndroid?: FreeFlixAndroidBridge;
    __freeflixCanGoBack?: boolean;
  }
}

export function isAndroidBuild(): boolean {
  try {
    return typeof __FREEFLIX_ANDROID_BUILD__ !== "undefined" && Boolean(__FREEFLIX_ANDROID_BUILD__);
  } catch {
    return false;
  }
}

export function isAndroidPlatform(): boolean {
  if (isAndroidBuild()) return true;
  if (typeof window === "undefined") return false;
  if (window.FreeFlixAndroid?.isAndroid?.()) return true;
  return /android/i.test(navigator.userAgent || "");
}

export function isTouchPhoneViewport(): boolean {
  if (typeof window === "undefined") return false;
  return (
    isAndroidPlatform() ||
    window.matchMedia("(max-width: 767px)").matches ||
    window.matchMedia("(pointer: coarse)").matches
  );
}

export function supportsMobilePip(videoEl?: HTMLVideoElement | null): boolean {
  if (typeof window === "undefined") return false;
  if (window.FreeFlixAndroid?.enterPipMode) {
    return window.FreeFlixAndroid.supportsPip ? window.FreeFlixAndroid.supportsPip() : true;
  }
  const v = videoEl as (HTMLVideoElement & {
    requestPictureInPicture?: () => Promise<PictureInPictureWindow>;
  }) | null;
  if (v && typeof v.requestPictureInPicture === "function") {
    return document.pictureInPictureEnabled !== false;
  }
  return isAndroidPlatform();
}

export async function enterMobilePipMode(
  aspectRatio?: number,
  videoEl?: HTMLVideoElement | null
): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const ratio =
    aspectRatio && Number.isFinite(aspectRatio) && aspectRatio > 0.4 && aspectRatio < 3
      ? aspectRatio
      : 16 / 9;
  const w = Math.round(ratio * 1000);
  const h = 1000;
  try {
    if (window.FreeFlixAndroid?.enterPipMode) {
      return Boolean(window.FreeFlixAndroid.enterPipMode(w, h));
    }
    const v = videoEl as (HTMLVideoElement & {
      requestPictureInPicture?: () => Promise<PictureInPictureWindow>;
    }) | null;
    if (v && typeof v.requestPictureInPicture === "function") {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await v.requestPictureInPicture();
      }
      return true;
    }
  } catch {
    // Ignore unsupported PiP errors
  }
  return false;
}

export function syncAndroidPlaybackState(playing: boolean, aspectRatio?: number): void {
  if (typeof window === "undefined") return;
  try {
    if (window.FreeFlixAndroid?.setPlaybackState) {
      const ratio =
        aspectRatio && Number.isFinite(aspectRatio) && aspectRatio > 0.4 && aspectRatio < 3
          ? aspectRatio
          : 16 / 9;
      window.FreeFlixAndroid.setPlaybackState(playing, Math.round(ratio * 1000), 1000);
    }
  } catch {
    // Ignore
  }
}

export function enterAndroidFullscreenLandscape(): void {
  if (typeof window === "undefined") return;
  try {
    if (window.FreeFlixAndroid?.enterFullscreenLandscape) {
      window.FreeFlixAndroid.enterFullscreenLandscape();
      return;
    }
    const docEl = document.documentElement as HTMLElement & {
      webkitRequestFullscreen?: () => Promise<void>;
    };
    if (!document.fullscreenElement) {
      (docEl.requestFullscreen?.() ?? docEl.webkitRequestFullscreen?.())?.catch?.(() => {});
    }
    const orientation = screen.orientation as ScreenOrientation & {
      lock?: (orientation: string) => Promise<void>;
    };
    orientation?.lock?.("landscape")?.catch(() => {});
  } catch {
    // Ignore unsupported orientation lock errors on desktop
  }
}

export function enterAndroidPortraitPlayer(): void {
  if (typeof window === "undefined") return;
  try {
    if (window.FreeFlixAndroid?.enterPortraitPlayer) {
      window.FreeFlixAndroid.enterPortraitPlayer();
      return;
    }
    const orientation = screen.orientation as ScreenOrientation & {
      lock?: (orientation: string) => Promise<void>;
    };
    orientation?.lock?.("portrait")?.catch(() => {});
  } catch {
    // Ignore
  }
}

export function exitAndroidFullscreenToBrowse(): void {
  if (typeof window === "undefined") return;
  try {
    if (window.FreeFlixAndroid?.exitFullscreenToBrowse) {
      window.FreeFlixAndroid.exitFullscreenToBrowse();
      return;
    }
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
    screen.orientation?.unlock?.();
  } catch {
    // Ignore
  }
}

export function exitAndroidPlayerMode(): void {
  if (typeof window === "undefined") return;
  try {
    if (window.FreeFlixAndroid?.exitPlayer) {
      window.FreeFlixAndroid.exitPlayer();
      return;
    }
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
    screen.orientation?.unlock?.();
  } catch {
    // Ignore
  }
}

export function hasNativeMediaVolume(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.FreeFlixAndroid?.setMediaVolume === "function"
  );
}

export function getAndroidMediaVolume(): number | null {
  if (typeof window === "undefined") return null;
  try {
    const val = window.FreeFlixAndroid?.getMediaVolume?.();
    return typeof val === "number" && Number.isFinite(val) ? val : null;
  } catch {
    return null;
  }
}

export function setAndroidMediaVolume(level: number): number | null {
  if (typeof window === "undefined") return null;
  try {
    const val = window.FreeFlixAndroid?.setMediaVolume?.(level);
    return typeof val === "number" && Number.isFinite(val) ? val : null;
  } catch {
    return null;
  }
}

export function hasNativeScreenBrightness(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.FreeFlixAndroid?.setScreenBrightness === "function"
  );
}

export function getAndroidScreenBrightness(): number | null {
  if (typeof window === "undefined") return null;
  try {
    const val = window.FreeFlixAndroid?.getScreenBrightness?.();
    return typeof val === "number" && Number.isFinite(val) ? val : null;
  } catch {
    return null;
  }
}

export function setAndroidScreenBrightness(level: number): number | null {
  if (typeof window === "undefined") return null;
  try {
    const val = window.FreeFlixAndroid?.setScreenBrightness?.(level);
    return typeof val === "number" && Number.isFinite(val) ? val : null;
  } catch {
    return null;
  }
}

export function hasNativeIspBypass(): boolean {
  if (typeof window === "undefined") return false;
  return typeof window.FreeFlixAndroid?.setIspBypassEnabled === "function";
}

export function setAndroidIspBypassEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.FreeFlixAndroid?.setIspBypassEnabled?.(enabled);
  } catch {
    // ignore
  }
}

export function canInstallAndroidApkInApp(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.FreeFlixAndroid?.downloadAndInstallApk === "function"
  );
}

export function downloadAndInstallAndroidApk(url: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (window.FreeFlixAndroid?.downloadAndInstallApk) {
      return Boolean(window.FreeFlixAndroid.downloadAndInstallApk(url));
    }
    if (window.FreeFlixAndroid?.openExternalUrl) {
      window.FreeFlixAndroid.openExternalUrl(url);
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

export function consumePendingAndroidSyncCode(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const val = window.FreeFlixAndroid?.consumePendingSyncCode?.();
    return val && val.trim().length > 0 ? val.trim() : null;
  } catch {
    return null;
  }
}
