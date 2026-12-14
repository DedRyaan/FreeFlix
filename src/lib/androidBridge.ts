export interface FreeFlixAndroidBridge {
  isAndroid?: () => boolean;
  enterFullscreenLandscape?: () => void;
  enterPortraitPlayer?: () => void;
  exitPlayer?: () => void;
  finishApp?: () => void;
  openExternalUrl?: (url: string) => void;
}

declare global {
  interface Window {
    FreeFlixAndroid?: FreeFlixAndroidBridge;
    __freeflixCanGoBack?: boolean;
  }
}

export function isAndroidPlatform(): boolean {
  if (typeof window === "undefined") return false;
  if (window.FreeFlixAndroid?.isAndroid?.()) return true;
  return /android/i.test(navigator.userAgent || "");
}

export function isTouchPhoneViewport(): boolean {
  if (typeof window === "undefined") return false;
  return isAndroidPlatform() || window.matchMedia("(max-width: 767px)").matches;
}

export function enterAndroidFullscreenLandscape(): void {
  if (typeof window === "undefined") return;
  try {
    if (window.FreeFlixAndroid?.enterFullscreenLandscape) {
      window.FreeFlixAndroid.enterFullscreenLandscape();
      return;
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
    screen.orientation?.unlock?.();
  } catch {
    // Ignore
  }
}
