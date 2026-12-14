export interface FreeFlixAndroidBridge {
  isAndroid?: () => boolean;
  enterFullscreenLandscape?: () => void;
  enterPortraitPlayer?: () => void;
  exitPlayer?: () => void;
  finishApp?: () => void;
  openExternalUrl?: (url: string) => void;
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
