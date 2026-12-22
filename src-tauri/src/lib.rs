pub mod adblock;
pub mod cache;
pub mod commands;
pub mod db;
pub mod doh;
pub mod error;
pub mod intro;
pub mod primewire;
pub mod proxy;
pub mod stream;
pub mod sync;
pub mod tmdb;

use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use reqwest::Client;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri::menu::{MenuBuilder, MenuItemBuilder};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri::webview::NewWindowResponse;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri::WindowEvent;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tracing_subscriber::EnvFilter;

use crate::adblock::AdblockEngine;
use crate::cache::AppCaches;
use crate::db::Database;
use crate::doh::DohResolver;
use crate::intro::IntroClient;
use crate::primewire::PrimeWireClient;
use crate::proxy::{start_proxy_server_with_tunnel, ProxyState};
use crate::stream::ProviderManager;
use crate::sync::SyncClient;
use crate::tmdb::TmdbClient;

static ANDROID_ADBLOCK: OnceLock<AdblockEngine> = OnceLock::new();
static ANDROID_PROXY_PORT: OnceLock<u16> = OnceLock::new();

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_com_freeflix_mobile_MainActivity_nativeGetProxyPort(
    _env: jni::JNIEnv,
    _class: jni::objects::JObject,
) -> jni::sys::jint {
    ANDROID_PROXY_PORT.get().copied().unwrap_or(0) as jni::sys::jint
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_com_freeflix_mobile_MainActivity_nativeGetPlayerBridgeScript(
    env: jni::JNIEnv,
    _class: jni::objects::JObject,
) -> jni::sys::jstring {
    match env.new_string(PLAYER_BRIDGE_SCRIPT) {
        Ok(s) => s.into_raw(),
        Err(_) => std::ptr::null_mut(),
    }
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_com_freeflix_mobile_MainActivity_nativeShouldBlockUrl(
    mut env: jni::JNIEnv,
    _class: jni::objects::JObject,
    j_url: jni::objects::JString,
    j_referer: jni::objects::JString,
    j_req_type: jni::objects::JString,
) -> jni::sys::jboolean {
    let url: String = env
        .get_string(&j_url)
        .map(Into::into)
        .unwrap_or_default();
    let referer: String = env
        .get_string(&j_referer)
        .map(Into::into)
        .unwrap_or_default();
    let req_type: String = env
        .get_string(&j_req_type)
        .map(Into::into)
        .unwrap_or_else(|_| "other".to_string());

    let blocked = ANDROID_ADBLOCK
        .get()
        .map(|engine| engine.should_block(&url, &referer, "cross-site", &req_type, "GET"))
        .unwrap_or_else(|| adblock::is_blocked_url(&url));

    if blocked { 1 } else { 0 }
}

#[derive(Clone)]
pub struct AppState {
    pub db: Database,
    pub caches: AppCaches,
    pub tmdb: TmdbClient,
    pub intro: IntroClient,
    pub primewire: PrimeWireClient,
    pub proxy: ProxyState,
    pub providers: ProviderManager,
    pub sync: SyncClient,
    pub http: Client,
    pub doh: DohResolver,
}

#[derive(Default)]
pub struct WindowModeInner {
    pub is_pip: bool,
    pub is_hidden_to_tray: bool,
    pub prev_pos: Option<tauri::PhysicalPosition<i32>>,
    pub prev_size: Option<tauri::PhysicalSize<u32>>,
    pub prev_maximized: bool,
    pub pip_aspect: Option<f64>,
    pub last_pip_size: Option<tauri::PhysicalSize<u32>>,
    pub last_programmatic_resize: Option<Instant>,
    pub last_toggle: Option<Instant>,
}

#[derive(Default)]
pub struct WindowModeState {
    pub inner: Mutex<WindowModeInner>,
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn enter_pip_window(app: &AppHandle, aspect_ratio: Option<f64>) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };

    let stored_ratio = if let Some(mode_state) = app.try_state::<WindowModeState>() {
        if let Ok(mut guard) = mode_state.inner.lock() {
            if !guard.is_pip {
                guard.prev_maximized = win.is_maximized().unwrap_or(false);
                if !guard.prev_maximized {
                    guard.prev_pos = win.outer_position().ok();
                    guard.prev_size = win.inner_size().ok();
                }
            }
            if let Some(r) = aspect_ratio.filter(|r| r.is_finite() && *r > 0.5 && *r < 3.0) {
                guard.pip_aspect = Some(r);
            }
            guard.is_pip = true;
            guard.is_hidden_to_tray = false;
            guard.last_toggle = Some(Instant::now());
            guard.pip_aspect
        } else {
            aspect_ratio
        }
    } else {
        aspect_ratio
    };

    if win.is_maximized().unwrap_or(false) {
        let _ = win.unmaximize();
    }
    let ratio = stored_ratio
        .filter(|r| r.is_finite() && *r > 0.5)
        .unwrap_or(16.0 / 9.0)
        .clamp(0.75, 2.6);
    let logical_w = 480.0_f64;
    let logical_h = (logical_w / ratio).round().clamp(160.0, 440.0);
    let min_h = (260.0 / ratio).round().clamp(130.0, 280.0);

    let _ = win.set_decorations(false);
    let _ = win.set_always_on_top(true);
    let _ = win.set_skip_taskbar(true);
    let _ = win.set_resizable(true);
    let _ = win.set_min_size(Some(tauri::LogicalSize::new(260.0, min_h)));

    let scale = win
        .current_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .unwrap_or(1.0);
    let pip_w = (logical_w * scale).round() as u32;
    let pip_h = (logical_h * scale).round() as u32;

    if let Some(mode_state) = app.try_state::<WindowModeState>() {
        if let Ok(mut guard) = mode_state.inner.lock() {
            guard.last_pip_size = Some(tauri::PhysicalSize::new(pip_w, pip_h));
            guard.last_programmatic_resize = Some(Instant::now());
        }
    }

    let _ = win.set_size(tauri::LogicalSize::new(logical_w, logical_h));

    if let Ok(Some(monitor)) = win.current_monitor() {
        let m_scale = monitor.scale_factor();
        let wa = monitor.work_area();
        let m_pip_w = (logical_w * m_scale).round() as i32;
        let m_pip_h = (logical_h * m_scale).round() as i32;
        let margin = (20.0 * m_scale).round() as i32;
        let x = wa.position.x + wa.size.width as i32 - m_pip_w - margin;
        let y = wa.position.y + wa.size.height as i32 - m_pip_h - margin;
        let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
    }

    let _ = win.show();
    let _ = win.unminimize();
    let _ = win.set_focus();
    let _ = app.emit("freeflix://pip-mode", true);
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn set_pip_aspect_ratio(app: &AppHandle, aspect_ratio: f64) {
    if !aspect_ratio.is_finite() || aspect_ratio < 0.5 || aspect_ratio > 3.0 {
        return;
    }
    let ratio = aspect_ratio.clamp(0.75, 2.6);

    let Some(win) = app.get_webview_window("main") else {
        return;
    };

    let (is_pip, already_close) = if let Some(mode_state) = app.try_state::<WindowModeState>() {
        if let Ok(mut guard) = mode_state.inner.lock() {
            let prev_close = guard
                .pip_aspect
                .map(|p| (p - ratio).abs() < 0.02)
                .unwrap_or(false);
            guard.pip_aspect = Some(ratio);
            (guard.is_pip, prev_close)
        } else {
            return;
        }
    } else {
        return;
    };

    if !is_pip || already_close {
        return;
    }

    let Ok(cur_size) = win.inner_size() else {
        return;
    };
    let scale = win
        .current_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .unwrap_or(1.0);

    let min_h = (260.0 / ratio).round().clamp(130.0, 280.0);
    let _ = win.set_min_size(Some(tauri::LogicalSize::new(260.0, min_h)));

    let target_w = cur_size.width.max((260.0 * scale).round() as u32);
    let target_h = ((target_w as f64) / ratio)
        .round()
        .clamp(130.0 * scale, 650.0 * scale) as u32;

    if (cur_size.height as i32 - target_h as i32).abs() <= 2 {
        return;
    }

    if let Some(mode_state) = app.try_state::<WindowModeState>() {
        if let Ok(mut guard) = mode_state.inner.lock() {
            guard.last_pip_size = Some(tauri::PhysicalSize::new(target_w, target_h));
            guard.last_programmatic_resize = Some(Instant::now());
        }
    }

    // Keep window anchored smoothly inside monitor work area when height changes
    if let (Ok(cur_pos), Ok(Some(monitor))) = (win.outer_position(), win.current_monitor()) {
        let wa = monitor.work_area();
        let max_y = wa.position.y + wa.size.height as i32 - target_h as i32 - (12.0 * scale).round() as i32;
        if cur_pos.y > max_y {
            let _ = win.set_position(tauri::PhysicalPosition::new(
                cur_pos.x,
                max_y.max(wa.position.y),
            ));
        }
    }

    let _ = win.set_size(tauri::PhysicalSize::new(target_w, target_h));
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn exit_pip_and_restore(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };

    let (was_pip, prev_pos, prev_size, prev_maximized) =
        if let Some(mode_state) = app.try_state::<WindowModeState>() {
            if let Ok(mut guard) = mode_state.inner.lock() {
                let res = (
                    guard.is_pip,
                    guard.prev_pos,
                    guard.prev_size,
                    guard.prev_maximized,
                );
                guard.is_pip = false;
                guard.is_hidden_to_tray = false;
                guard.last_toggle = Some(Instant::now());
                res
            } else {
                (false, None, None, false)
            }
        } else {
            (false, None, None, false)
        };

    let _ = win.set_always_on_top(false);
    let _ = win.set_decorations(true);
    let _ = win.set_skip_taskbar(false);
    let _ = win.set_min_size(Some(tauri::LogicalSize::new(1024.0, 640.0)));

    if was_pip {
        if let Some(size) = prev_size {
            let _ = win.set_size(size);
        } else {
            let _ = win.set_size(tauri::LogicalSize::new(1400.0, 860.0));
        }
        if let Some(pos) = prev_pos {
            let _ = win.set_position(pos);
        }
        if prev_maximized {
            let _ = win.maximize();
        }
    }

    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
    let _ = app.emit("freeflix://pip-mode", false);
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn hide_to_tray_window(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    if let Some(mode_state) = app.try_state::<WindowModeState>() {
        if let Ok(mut guard) = mode_state.inner.lock() {
            guard.is_pip = false;
            guard.is_hidden_to_tray = true;
            guard.last_toggle = Some(Instant::now());
        }
    }
    let _ = win.set_always_on_top(false);
    let _ = win.set_decorations(true);
    let _ = win.set_skip_taskbar(true);
    let _ = win.hide();
    let _ = app.emit("freeflix://pip-mode", false);
}

pub fn get_pip_mode_flag(app: &AppHandle) -> bool {
    app.try_state::<WindowModeState>()
        .and_then(|s| s.inner.lock().ok().map(|g| g.is_pip))
        .unwrap_or(false)
}

#[cfg(any(target_os = "android", target_os = "ios"))]
pub fn enter_pip_window(app: &AppHandle, _aspect_ratio: Option<f64>) {
    if let Some(mode_state) = app.try_state::<WindowModeState>() {
        if let Ok(mut guard) = mode_state.inner.lock() {
            guard.is_pip = true;
        }
    }
    let _ = app.emit("freeflix://pip-mode", true);
}

#[cfg(any(target_os = "android", target_os = "ios"))]
pub fn set_pip_aspect_ratio(_app: &AppHandle, _aspect_ratio: f64) {}

#[cfg(any(target_os = "android", target_os = "ios"))]
pub fn exit_pip_and_restore(app: &AppHandle) {
    if let Some(mode_state) = app.try_state::<WindowModeState>() {
        if let Ok(mut guard) = mode_state.inner.lock() {
            guard.is_pip = false;
        }
    }
    let _ = app.emit("freeflix://pip-mode", false);
}

#[cfg(any(target_os = "android", target_os = "ios"))]
pub fn hide_to_tray_window(_app: &AppHandle) {}

fn is_allowed_navigation(url: &tauri::Url) -> bool {
    if adblock::is_blocked_url(url.as_str()) && url.scheme().starts_with("http") {
        return false;
    }
    match url.scheme() {
        "tauri" | "about" | "blob" | "data" => true,
        "http" | "https" => {
            let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
            // Only allow local Tauri/Vite/loopback origins for top-level navigation;
            // block all external redirects and ad/tracker navigations.
            host == "tauri.localhost" || host == "localhost" || host == "127.0.0.1"
        }
        _ => false,
    }
}

#[cfg(target_os = "windows")]
fn install_webview2_adblock(window: &tauri::WebviewWindow, adblock: AdblockEngine) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment, COREWEBVIEW2_WEB_RESOURCE_CONTEXT,
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_CSP_VIOLATION_REPORT,
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FETCH,
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FONT, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_IMAGE,
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_MEDIA, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_PING,
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_SCRIPT, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_STYLESHEET,
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_WEBSOCKET,
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_XML_HTTP_REQUEST,
    };
    use webview2_com::{take_pwstr, WebResourceRequestedEventHandler};
    use windows_core::{w, Interface, HSTRING, PWSTR};

    let _ = window.with_webview(|platform_wv| unsafe {
        let controller = platform_wv.controller();
        let Ok(core) = controller.CoreWebView2() else {
            return;
        };
        let Ok(core2) = core.cast::<webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_2>() else {
            return;
        };
        let Ok(env): Result<ICoreWebView2Environment, _> = core2.Environment() else {
            return;
        };

        // Only filter HTTP/HTTPS subresources — NEVER intercept blob:, data:, ws:, or tauri:
        let _ = core.AddWebResourceRequestedFilter(
            w!("http://*/*"),
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
        );
        let _ = core.AddWebResourceRequestedFilter(
            w!("https://*/*"),
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
        );

        let mut token: i64 = 0;
        let handler = WebResourceRequestedEventHandler::create(Box::new(move |_sender, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let Ok(req) = args.Request() else {
                return Ok(());
            };
            let mut uri_ptr = PWSTR::null();
            if req.Uri(&mut uri_ptr).is_ok() && !uri_ptr.is_null() {
                let uri = take_pwstr(uri_ptr);
                if uri.starts_with("http://") || uri.starts_with("https://") {
                    let mut ctx = COREWEBVIEW2_WEB_RESOURCE_CONTEXT::default();
                    let _ = args.ResourceContext(&mut ctx);
                    let req_type = if ctx == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT {
                        "subdocument"
                    } else if ctx == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_SCRIPT {
                        "script"
                    } else if ctx == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_STYLESHEET {
                        "stylesheet"
                    } else if ctx == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_IMAGE {
                        "image"
                    } else if ctx == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_MEDIA {
                        "media"
                    } else if ctx == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FONT {
                        "font"
                    } else if ctx == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_XML_HTTP_REQUEST {
                        "xhr"
                    } else if ctx == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FETCH {
                        "fetch"
                    } else if ctx == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_PING {
                        "ping"
                    } else if ctx == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_WEBSOCKET {
                        "websocket"
                    } else if ctx == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_CSP_VIOLATION_REPORT {
                        "csp_report"
                    } else {
                        "other"
                    };

                    let mut method_ptr = PWSTR::null();
                    let method = if req.Method(&mut method_ptr).is_ok() && !method_ptr.is_null() {
                        take_pwstr(method_ptr)
                    } else {
                        "GET".to_string()
                    };

                    let (referer, sec_fetch_site) = if let Ok(headers) = req.Headers() {
                        let mut ref_ptr = PWSTR::null();
                        let referer_val = if headers.GetHeader(w!("Referer"), &mut ref_ptr).is_ok()
                            && !ref_ptr.is_null()
                        {
                            take_pwstr(ref_ptr)
                        } else {
                            String::new()
                        };

                        let mut sfs_ptr = PWSTR::null();
                        let sfs_val =
                            if headers.GetHeader(w!("Sec-Fetch-Site"), &mut sfs_ptr).is_ok()
                                && !sfs_ptr.is_null()
                            {
                                take_pwstr(sfs_ptr)
                            } else {
                                String::new()
                            };

                        (referer_val, sfs_val)
                    } else {
                        (String::new(), String::new())
                    };

                    if adblock.should_block(&uri, &referer, &sec_fetch_site, req_type, &method) {
                        tracing::debug!("WebView2 uBlock blocked [{}]: {}", req_type, uri);
                        if let Ok(resp) = env.CreateWebResourceResponse(
                            None,
                            403,
                            &HSTRING::from("Blocked"),
                            &HSTRING::from("Content-Type: text/plain"),
                        ) {
                            let _ = args.SetResponse(&resp);
                        }
                    }
                }
            }
            Ok(())
        }));

        let _ = core.add_WebResourceRequested(&handler, &mut token);
    });
}

const PLAYER_BRIDGE_SCRIPT: &str = r#"
(function() {
  if (window === window.top) return;
  if (/(^|\.)(cloudflare\.com|hcaptcha\.com|recaptcha\.net)$/i.test(window.location.hostname)) return;
  if (window.__freeflixBridgeInstalled) return;
  window.__freeflixBridgeInstalled = true;

  // Hardened popup/popunder & push-notification blocker inside third-party player iframes.
  // Returns an inert stub Window object so anti-adblock popup-check gates unlock playback silently without opening any window.
  var freeflixFakeWindow = {
    closed: false,
    close: function() { this.closed = true; },
    focus: function() {},
    blur: function() {},
    postMessage: function() {},
    opener: null,
    location: { href: 'about:blank', replace: function() {}, assign: function() {} }
  };
  try {
    Object.defineProperty(window, 'open', {
      value: function() { return freeflixFakeWindow; },
      writable: false,
      configurable: false
    });
  } catch (e) {
    try { window.open = function() { return freeflixFakeWindow; }; } catch (e2) {}
  }

  try {
    if (typeof window.Notification !== 'undefined') {
      Object.defineProperty(window, 'Notification', {
        value: function() { return null; },
        writable: false,
        configurable: false
      });
      window.Notification.permission = 'denied';
      window.Notification.requestPermission = function() { return Promise.resolve('denied'); };
    }
  } catch (e) {}

  // Track Shadow DOM roots (even mode:'closed') on video host sub-frames so in-page push ads cannot hide inside shadow roots.
  // Never wrap attachShadow on primewire.mov itself so Cloudflare Turnstile integrity remains untouched.
  var trackedShadowHosts = [];
  try {
    if (!/(^|\.)primewire\.mov$/i.test(window.location.hostname)) {
      var origAttachShadow = Element.prototype.attachShadow;
      if (origAttachShadow) {
        Element.prototype.attachShadow = function(init) {
          var root = origAttachShadow.call(this, init);
          trackedShadowHosts.push({ host: this, root: root });
          return root;
        };
      }
    }
  } catch (e) {}

  var IPP_AD_TEXT_RE = /click\s*here|to\s*continue\s*watching|are\s*you\s*18\+|confirm!|allow\s*notifications|tap\s*ok|1xbet|casino|betting|your\s*device\s*is|download\s*now|install\s*extension|update\s*browser|claim\s*your/i;

  function isProtectedPlayerElement(el) {
    if (!el || el.id === 'ad-detector' || el.id === 'embed-root' || el.id === 'player-button-container' || el.id === 'player-button') return true;
    if (el.tagName === 'VIDEO' || el.tagName === 'BODY' || el.tagName === 'HTML') return true;
    if (el.src && /cloudflare\.com/i.test(el.src)) return true;
    if (el.closest && el.closest('[class*="turnstile" i], [id*="cf-" i], [class*="cf-" i]')) return true;
    if (el.querySelector && el.querySelector('video, iframe[src*="cloudflare" i]')) return true;
    return false;
  }

  function looksLikeInPagePushCard(el) {
    if (!el || isProtectedPlayerElement(el)) return false;
    var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (!rect || rect.width < 120 || rect.height < 60) return false;
    // Do not remove elements spanning full player viewport unless hidden overlay
    if (rect.width > window.innerWidth * 0.72 && rect.height > window.innerHeight * 0.72) return false;

    var cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (!cs) return false;
    if (cs.position !== 'fixed' && cs.position !== 'absolute') return false;

    var txt = (el.innerText || el.textContent || '').trim();
    if (txt && IPP_AD_TEXT_RE.test(txt) && rect.width <= 500 && rect.height <= 420) {
      return true;
    }

    // Floating white/bright right-edge card with external link or high z-index (classic Monetag/Propeller IPP)
    var z = parseInt(cs.zIndex || '0', 10);
    var onRightSide = rect.right >= window.innerWidth - 40 && rect.left >= window.innerWidth * 0.45;
    var hasExternalAnchor = el.querySelector && el.querySelector('a[target="_blank"]');
    if (z >= 999 && onRightSide && rect.width <= 460 && rect.height <= 360) {
      if (hasExternalAnchor || /rgb\(255,\s*255,\s*255\)/i.test(cs.backgroundColor || '')) {
        return true;
      }
    }
    return false;
  }

  function sweepInPageAdsInRoot(root) {
    if (!root || !root.querySelectorAll) return;
    try {
      // Protect #player-button-container ad-click gate overlays and never strip high-zIndex gate divs that carry direct onclick handlers
      var nonRemoveHideSelectors = [
        '[aria-label*="opens in a new tab" i]:not(#player-button-container)',
        '[aria-label^="Ad " i]:not(#player-button-container)'
      ];
      for (var nr = 0; nr < nonRemoveHideSelectors.length; nr++) {
        var nrFound = root.querySelectorAll(nonRemoveHideSelectors[nr]);
        for (var nj = 0; nj < nrFound.length; nj++) {
          if (!isProtectedPlayerElement(nrFound[nj])) {
            nrFound[nj].style.setProperty('display', 'none', 'important');
            nrFound[nj].style.setProperty('pointer-events', 'none', 'important');
            nrFound[nj].style.setProperty('visibility', 'hidden', 'important');
          }
        }
      }

      var explicitSelectors = [
        'a[target="_blank"][style*="position: fixed"]',
        'a[target="_blank"][style*="position:fixed"]',
        '[class*="inpage" i]',
        '[id*="inpage" i]',
        '[class*="social-bar" i]',
        '[class*="socialbar" i]',
        '[class*="popunder" i]',
        'div[style*="z-index: 214748364"]'
      ];
      for (var s = 0; s < explicitSelectors.length; s++) {
        var found = root.querySelectorAll(explicitSelectors[s]);
        for (var j = 0; j < found.length; j++) {
          if (!isProtectedPlayerElement(found[j])) {
            found[j].style.setProperty('display', 'none', 'important');
            found[j].style.setProperty('pointer-events', 'none', 'important');
            try { found[j].remove(); } catch (e) {}
          }
        }
      }

      var candidates = root.querySelectorAll('div, aside, section, a, iframe');
      for (var i = 0; i < candidates.length; i++) {
        var el = candidates[i];
        if (looksLikeInPagePushCard(el)) {
          el.style.setProperty('display', 'none', 'important');
          el.style.setProperty('pointer-events', 'none', 'important');
          try { el.remove(); } catch (e) {}
        }
      }
    } catch (e) {}
  }

  function sweepAllAds() {
    sweepInPageAdsInRoot(document);
    for (var i = trackedShadowHosts.length - 1; i >= 0; i--) {
      var item = trackedShadowHosts[i];
      if (!document.contains(item.host)) {
        trackedShadowHosts.splice(i, 1);
        continue;
      }
      var hostRect = item.host.getBoundingClientRect ? item.host.getBoundingClientRect() : null;
      var shadowTxt = (item.root.textContent || '').trim();
      if (
        (shadowTxt && IPP_AD_TEXT_RE.test(shadowTxt)) ||
        (hostRect && hostRect.width > 120 && hostRect.width <= 480 && hostRect.height <= 400 && hostRect.right >= window.innerWidth - 40 && !item.host.querySelector('video'))
      ) {
        try { item.host.remove(); } catch (e) {}
        continue;
      }
      sweepInPageAdsInRoot(item.root);
    }
  }

  try {
    var obs = new MutationObserver(function() { sweepAllAds(); });
    obs.observe(document.documentElement || document, { childList: true, subtree: true });
  } catch (e) {}
  setInterval(sweepAllAds, 600);

  // Block clickjacking popunders & off-origin target=_blank anchor traps
  function neutralizeTrap(e) {
    try {
      var target = e.target;
      if (!target) return;
      var anchor = target.closest ? target.closest('a[target="_blank"], a[rel*="noopener"], a[onclick]') : null;
      if (anchor && anchor.href && anchor.href.indexOf('http') === 0) {
        try {
          var dest = new URL(anchor.href);
          if (dest.origin !== window.location.origin) {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            return;
          }
        } catch (err) {}
      }

      // If an invisible full-screen overlay sits above <video> without a direct gate onclick, disable its pointerEvents so clicks hit controls
      if (target.tagName && target.tagName !== 'VIDEO' && target.tagName !== 'BUTTON' && target.tagName !== 'INPUT' && target.id !== 'player-button-container' && typeof target.onclick !== 'function') {
        var rect = target.getBoundingClientRect ? target.getBoundingClientRect() : null;
        if (rect && rect.width > window.innerWidth * 0.65 && rect.height > window.innerHeight * 0.65) {
          var cs = window.getComputedStyle ? window.getComputedStyle(target) : null;
          var hasInteractiveText = (target.innerText || '').trim().length > 0;
          var hasButtons = target.querySelector && target.querySelector('video, button, [role="button"], input');
          if (cs && !hasButtons && !hasInteractiveText && (cs.opacity === '0' || cs.backgroundColor === 'rgba(0, 0, 0, 0)' || cs.backgroundColor === 'transparent')) {
            var z = parseInt(cs.zIndex || '0', 10);
            if (z >= 10 && document.querySelector('video')) {
              target.style.pointerEvents = 'none';
              e.preventDefault();
              e.stopPropagation();
              e.stopImmediatePropagation();
            }
          }
        }
      }
    } catch (err) {}
  }

  document.addEventListener('click', neutralizeTrap, true);
  document.addEventListener('pointerdown', neutralizeTrap, true);
  document.addEventListener('pointerup', neutralizeTrap, true);
  document.addEventListener('touchstart', neutralizeTrap, true);
  document.addEventListener('touchend', neutralizeTrap, true);
  document.addEventListener('mousedown', neutralizeTrap, true);

  // Neutralize off-origin programmatic popunder/redirect navigations inside third-party embeds
  try {
    var origAssign = window.location.assign ? window.location.assign.bind(window.location) : null;
    var origReplace = window.location.replace ? window.location.replace.bind(window.location) : null;
    var isBlockedRedirect = function(u) {
      if (typeof u !== 'string') return false;
      try {
        var dest = new URL(u, window.location.href);
        if (dest.protocol !== 'http:' && dest.protocol !== 'https:') return true;
        if (dest.origin !== window.location.origin && !/(^|\.)(cloudflare\.com|primewire\.mov|vidlink\.pro|vidsrc\.|vidcore\.|vidfast\.)/i.test(dest.hostname)) {
          return true;
        }
      } catch (e) {}
      return false;
    };
    if (origAssign) {
      window.location.assign = function(u) { if (!isBlockedRedirect(u)) return origAssign(u); };
    }
    if (origReplace) {
      window.location.replace = function(u) { if (!isBlockedRedirect(u)) return origReplace(u); };
    }
  } catch (e) {}

  var lastTimeSent = 0;
  var lastHostPlayClickAt = 0;
  var cleanUIRequested = false;
  var pipFitRequested = false;
  var playRequestedByHost = false;
  var userPausedByHost = false;

  function ensurePipFitStyle() {
    if (document.getElementById('freeflix-pip-fit-css')) return;
    try {
      var st = document.createElement('style');
      st.id = 'freeflix-pip-fit-css';
      st.textContent = [
        'html.freeflix-pip-fit, html.freeflix-pip-fit body {',
        '  margin: 0 !important;',
        '  padding: 0 !important;',
        '  width: 100vw !important;',
        '  height: 100vh !important;',
        '  overflow: hidden !important;',
        '  background: #000 !important;',
        '}',
        'html.freeflix-pip-fit iframe:not([src*="cloudflare" i]) {',
        '  position: fixed !important;',
        '  inset: 0 !important;',
        '  width: 100vw !important;',
        '  height: 100vh !important;',
        '  max-width: 100vw !important;',
        '  max-height: 100vh !important;',
        '  border: 0 !important;',
        '}',
        'html.freeflix-pip-fit video {',
        '  position: fixed !important;',
        '  inset: 0 !important;',
        '  width: 100vw !important;',
        '  height: 100vh !important;',
        '  max-width: none !important;',
        '  max-height: none !important;',
        '  object-fit: contain !important;',
        '  transform: none !important;',
        '  margin: 0 !important;',
        '}'
      ].join('\n');
      (document.head || document.documentElement).appendChild(st);
    } catch (e) {}
  }

  function applyPipFitState() {
    if (!document.documentElement) return;
    if (pipFitRequested && !hasVisibleTurnstile() && !document.querySelector('a.spla')) {
      ensurePipFitStyle();
      document.documentElement.classList.add('freeflix-pip-fit');
    } else {
      document.documentElement.classList.remove('freeflix-pip-fit');
    }
  }

  function ensureCleanStyle() {
    if (document.getElementById('freeflix-clean-player-css')) return;
    try {
      var st = document.createElement('style');
      st.id = 'freeflix-clean-player-css';
      st.textContent = [
        'html.freeflix-clean-active video::-webkit-media-controls,',
        'html.freeflix-clean-active video::-webkit-media-controls-enclosure { display: none !important; }',
        'html.freeflix-clean-active .bar,',
        'html.freeflix-clean-active .plyr__controls,',
        'html.freeflix-clean-active .plyr__control--overlaid,',
        'html.freeflix-clean-active .vjs-control-bar,',
        'html.freeflix-clean-active .vjs-big-play-button,',
        'html.freeflix-clean-active .jw-controls,',
        'html.freeflix-clean-active .jw-controlbar,',
        'html.freeflix-clean-active .jw-display-icon-container,',
        'html.freeflix-clean-active .fp-controls,',
        'html.freeflix-clean-active .art-bottom,',
        'html.freeflix-clean-active .art-controls,',
        'html.freeflix-clean-active .dplayer-controller,',
        'html.freeflix-clean-active .xgplayer-controls {',
        '  opacity: 0 !important;',
        '  pointer-events: none !important;',
        '  visibility: hidden !important;',
        '}'
      ].join('\n');
      (document.head || document.documentElement).appendChild(st);
    } catch (e) {}
  }

  function restoreHiddenHostUI() {
    try {
      if (document.documentElement) {
        document.documentElement.classList.remove('freeflix-clean-active');
      }
      var hidden = document.querySelectorAll('[data-ff-hidden-ui="1"]');
      for (var i = 0; i < hidden.length; i++) {
        hidden[i].removeAttribute('data-ff-hidden-ui');
        hidden[i].style.removeProperty('opacity');
        hidden[i].style.removeProperty('pointer-events');
        hidden[i].style.removeProperty('visibility');
      }
    } catch (e) {}
  }

  function applyCleanHostUI() {
    if (!cleanUIRequested || hasVisibleTurnstile()) {
      restoreHiddenHostUI();
      return;
    }
    var host = (window.location.hostname || '').toLowerCase();
    var isPrimeWireHost = host.indexOf('primewire.') !== -1;
    var v = findActiveVideo();
    if (isPrimeWireHost) {
      // On PrimeWire wrapper frame, only hide its .bar once splash is gone and embed iframe is active
      if (document.querySelector('a.spla') || !document.querySelector('iframe:not([src*="cloudflare" i])')) {
        restoreHiddenHostUI();
        return;
      }
      ensureCleanStyle();
      if (document.documentElement) document.documentElement.classList.add('freeflix-clean-active');
      return;
    }
    if (!v) {
      restoreHiddenHostUI();
      return;
    }

    ensureCleanStyle();
    if (document.documentElement) document.documentElement.classList.add('freeflix-clean-active');
    try {
      v.controls = false;
      v.removeAttribute('controls');
    } catch (e) {}

    // Also hide custom non-standard control overlays (cloud/settings/custom bars) without touching video or subtitles
    try {
      var nodes = document.querySelectorAll('header, footer, nav, button, div, span');
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (!el || el === v || (el.contains && el.contains(v)) || el.id === 'ad-detector') continue;
        var cls = String(el.className || '');
        if (/subtitle|caption|cue|track/i.test(cls)) continue;
        if (el.closest && el.closest('[class*="turnstile" i], [class*="cf-" i]')) continue;
        var r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        if (!r || r.width < 12 || r.height < 12) continue;
        // Skip full-viewport containers unless they only wrap controls
        if (r.width > window.innerWidth * 0.9 && r.height > window.innerHeight * 0.45) continue;

        var hasUIWidget = el.tagName === 'BUTTON' || (el.querySelector && el.querySelector('button, input[type="range"], svg'));
        if (!hasUIWidget) continue;

        var isTopBar = r.top <= 90 && r.height <= 95;
        var isBottomBar = r.bottom >= window.innerHeight - 130 && r.height <= 130;
        var isCornerIcon = r.width <= 110 && r.height <= 110 && (r.right >= window.innerWidth - 130 || r.left <= 130);

        if (isTopBar || isBottomBar || isCornerIcon) {
          el.setAttribute('data-ff-hidden-ui', '1');
          el.style.setProperty('opacity', '0', 'important');
          el.style.setProperty('pointer-events', 'none', 'important');
          el.style.setProperty('visibility', 'hidden', 'important');
        }
      }
    } catch (e) {}
  }

  function findActiveVideo() {
    var vids = document.querySelectorAll('video');
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i];
      if (v.readyState > 0 || v.currentSrc || v.src) return v;
    }
    return null;
  }

  function hasVisibleTurnstile() {
    try {
      var frames = document.querySelectorAll('iframe[src*="cloudflare" i], [class*="cf-turnstile" i]');
      for (var i = 0; i < frames.length; i++) {
        var r = frames[i].getBoundingClientRect ? frames[i].getBoundingClientRect() : null;
        if (r && r.width > 20 && r.height > 20) return true;
      }
    } catch (e) {}
    return false;
  }

  function trySafeAutoPlay() {
    var host = (window.location.hostname || '').toLowerCase();
    // Never interfere when an interactive Cloudflare Turnstile verification box is displayed
    if (hasVisibleTurnstile()) return;

    if (host === 'primewire.mov' || host.endsWith('.primewire.mov')) {
      if (window.__pwSplashHandled) return;
      var spla = document.querySelector('a.spla');
      if (spla) {
        window.__pwSplashHandled = true;
        try { spla.click(); } catch (e) {}
      }
      return;
    }

    // Inside nested video host sub-frame (e.g. Voe / PrimeVid / Filemoon): unlock ad-gate overlays or click player play button
    var now = Date.now();
    if (now - lastHostPlayClickAt < 450) return;
    try {
      // Check for invisible direct-link gate divs created by players like PrimeSunny (ut())
      var gateDivs = document.querySelectorAll('div');
      for (var gi = 0; gi < gateDivs.length; gi++) {
        var gd = gateDivs[gi];
        if (typeof gd.onclick === 'function' && gd.id !== 'player-button-container') {
          var gcs = window.getComputedStyle ? window.getComputedStyle(gd) : null;
          var gz = gcs ? parseInt(gcs.zIndex || '0', 10) : 0;
          if (gz >= 9000 && !(gd.innerText || '').trim()) {
            lastHostPlayClickAt = now;
            gd.click();
            return;
          }
        }
      }
      var pbc = document.getElementById('player-button-container');
      if (pbc && typeof pbc.onclick === 'function') {
        lastHostPlayClickAt = now;
        pbc.click();
        return;
      }
      if (now - lastHostPlayClickAt < 2000) return;
      var btn = document.querySelector(
        '.vjs-big-play-button, .plyr__control--overlaid, .jw-icon-display, .netflix-play-button, [aria-label="Play video" i], [aria-label="Play" i], button[class*="play" i]:not([class*="ad" i])'
      );
      if (btn && !btn.closest('a[target="_blank"], [class*="cf-turnstile" i], .bar')) {
        var r = btn.getBoundingClientRect ? btn.getBoundingClientRect() : null;
        var isKnownOverlayBtn = btn.classList && (btn.classList.contains('netflix-play-button') || btn.classList.contains('vjs-big-play-button'));
        if (isKnownOverlayBtn || (r && r.width > 10 && r.height > 10)) {
          lastHostPlayClickAt = now;
          btn.click();
        }
      }
    } catch (e) {}
  }

  // Forward keyboard shortcuts from focused player iframes up to FreeFlix top window
  window.addEventListener('keydown', function(e) {
    try {
      var active = document.activeElement;
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.isContentEditable)) {
        return;
      }
      if (e.altKey && e.shiftKey && (e.key === 'z' || e.key === 'Z' || e.code === 'KeyZ')) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        window.top.postMessage({ type: 'FREEFLIX_PIP_SHORTCUT' }, '*');
        return;
      }
      var k = e.key;
      if (
        k === ' ' || k === 'Spacebar' ||
        k === 'ArrowLeft' || k === 'ArrowRight' ||
        k === 'f' || k === 'F' ||
        k === 'm' || k === 'M' ||
        k === 'Escape'
      ) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        window.top.postMessage({ type: 'FREEFLIX_KEY_EVENT', key: k, code: e.code || '' }, '*');
      }
    } catch (err) {}
  }, true);

  var lastCapabilitiesSig = '';

  function ensureVideoFitStyle(fit) {
    try {
      var st = document.getElementById('freeflix-video-fit-css');
      if (!st) {
        st = document.createElement('style');
        st.id = 'freeflix-video-fit-css';
        (document.head || document.documentElement).appendChild(st);
      }
      st.textContent = fit === 'cover'
        ? 'video { object-fit: cover !important; }'
        : '';
    } catch (e) {}
  }

  function findJwPlayer() {
    try {
      if (typeof window.jwplayer === 'function') {
        var jw = window.jwplayer();
        if (jw && typeof jw.getState === 'function') return jw;
      }
    } catch (e) {}
    return null;
  }

  function findVideoJsPlayer() {
    try {
      if (window.videojs && typeof window.videojs.getAllPlayers === 'function') {
        var all = window.videojs.getAllPlayers();
        if (all && all.length > 0) return all[0];
      }
    } catch (e) {}
    return null;
  }

  function findPlyrPlayer() {
    try {
      var el = document.querySelector('.plyr');
      if (el && el.plyr) return el.plyr;
    } catch (e) {}
    return null;
  }

  function detectHostDomControls() {
    var hasSettings = false;
    var hasCaptions = false;
    try {
      var btns = document.querySelectorAll('button, [role="button"], .jw-icon, .vjs-menu-button');
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        var txt = ((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '') + ' ' + String(b.className || '') + ' ' + (b.textContent || '')).toLowerCase();
        if (/quality|setting|gear|1080|720|resolution|server|source/.test(txt)) hasSettings = true;
        if (/caption|subtitle|\bcc\b/.test(txt)) hasCaptions = true;
      }
    } catch (e) {}
    return { hasSettings: hasSettings, hasCaptions: hasCaptions };
  }

  function collectAndPostCapabilities(v, force) {
    try {
      var jw = findJwPlayer();
      var vjs = !jw ? findVideoJsPlayer() : null;
      var plyr = (!jw && !vjs) ? findPlyrPlayer() : null;
      var dom = detectHostDomControls();

      var providerHint = jw ? 'jwplayer' : (vjs ? 'videojs' : (plyr ? 'plyr' : 'native'));
      var qualities = [];
      var currentQuality = -1;
      var subtitles = [];
      var currentSubtitle = -1;
      var audioTracks = [];
      var currentAudio = 0;

      if (jw) {
        try {
          var jq = jw.getQualityLevels ? jw.getQualityLevels() : [];
          var curQ = jw.getCurrentQuality ? jw.getCurrentQuality() : 0;
          if (jq && jq.length > 1) {
            for (var qi = 0; qi < jq.length; qi++) {
              var lbl = jq[qi].label || (jq[qi].height ? (jq[qi].height + 'p') : ('Level ' + qi));
              if (lbl.toLowerCase() === 'auto') continue;
              qualities.push({ index: qi, label: lbl, height: jq[qi].height || 0 });
            }
            currentQuality = curQ === 0 && jq[0] && String(jq[0].label || '').toLowerCase() === 'auto' ? -1 : curQ;
          }
        } catch (e) {}
        try {
          var jc = jw.getCaptionsList ? jw.getCaptionsList() : [];
          var curC = jw.getCurrentCaptions ? jw.getCurrentCaptions() : 0;
          if (jc && jc.length > 0) {
            for (var ci = 0; ci < jc.length; ci++) {
              var clbl = jc[ci].label || jc[ci].name || ('Track ' + ci);
              if (ci === 0 && /off|disable|none/i.test(clbl)) continue;
              subtitles.push({ index: ci, label: clbl, lang: jc[ci].id || '' });
            }
            currentSubtitle = curC > 0 ? curC : -1;
          }
        } catch (e) {}
        try {
          var ja = jw.getAudioTracks ? jw.getAudioTracks() : [];
          var curA = jw.getCurrentAudioTrack ? jw.getCurrentAudioTrack() : 0;
          if (ja && ja.length > 1) {
            for (var ai = 0; ai < ja.length; ai++) {
              audioTracks.push({
                index: ai,
                label: ja[ai].name || ja[ai].label || ('Audio ' + (ai + 1)),
                lang: ja[ai].language || ''
              });
            }
            currentAudio = curA;
          }
        } catch (e) {}
      } else {
        if (vjs && typeof vjs.qualityLevels === 'function') {
          try {
            var ql = vjs.qualityLevels();
            if (ql && ql.length > 1) {
              var activeHeights = 0;
              var onlyEnabledIdx = -1;
              for (var vi = 0; vi < ql.length; vi++) {
                var qitem = ql[vi];
                if (qitem.enabled) { activeHeights++; onlyEnabledIdx = vi; }
                qualities.push({
                  index: vi,
                  label: qitem.height ? (qitem.height + 'p') : ('Level ' + vi),
                  height: qitem.height || 0
                });
              }
              currentQuality = activeHeights === 1 ? onlyEnabledIdx : -1;
            }
          } catch (e) {}
        } else if (plyr && plyr.config && plyr.config.quality && Array.isArray(plyr.config.quality.options) && plyr.config.quality.options.length > 1) {
          try {
            var opts = plyr.config.quality.options;
            for (var pi = 0; pi < opts.length; pi++) {
              qualities.push({ index: Number(opts[pi]), label: opts[pi] + 'p', height: Number(opts[pi]) || 0 });
            }
            currentQuality = Number(plyr.quality) || -1;
          } catch (e) {}
        }

        if (v && v.textTracks && v.textTracks.length > 0) {
          for (var ti = 0; ti < v.textTracks.length; ti++) {
            var tt = v.textTracks[ti];
            if (tt.kind && tt.kind !== 'subtitles' && tt.kind !== 'captions') continue;
            subtitles.push({
              index: ti,
              label: tt.label || tt.language || ('Subtitles ' + (ti + 1)),
              lang: tt.language || ''
            });
            if (tt.mode === 'showing') currentSubtitle = ti;
          }
        }
        if (v && v.audioTracks && v.audioTracks.length > 1) {
          for (var ati = 0; ati < v.audioTracks.length; ati++) {
            var at = v.audioTracks[ati];
            audioTracks.push({
              index: ati,
              label: at.label || at.language || ('Audio ' + (ati + 1)),
              lang: at.language || ''
            });
            if (at.enabled) currentAudio = ati;
          }
        }
      }

      var payload = {
        type: 'FREEFLIX_CAPABILITIES',
        providerHint: providerHint,
        qualities: qualities,
        currentQuality: currentQuality,
        subtitles: subtitles,
        currentSubtitle: currentSubtitle,
        audioTracks: audioTracks,
        currentAudio: currentAudio,
        hasHostSettings: dom.hasSettings,
        hasHostCaptions: dom.hasCaptions
      };
      var sig = JSON.stringify(payload);
      if (force || sig !== lastCapabilitiesSig) {
        lastCapabilitiesSig = sig;
        window.top.postMessage(payload, '*');
      }
    } catch (e) {}
  }

  function postVideoEvent(name, v) {
    try {
      if (!v) return;
      var dur = isFinite(v.duration) ? v.duration : 0;
      var cur = isFinite(v.currentTime) ? v.currentTime : 0;
      if (dur <= 0 && cur <= 0 && name === 'timeupdate') return;
      var bufEnd = 0;
      try {
        if (v.buffered && v.buffered.length > 0) {
          bufEnd = v.buffered.end(v.buffered.length - 1);
        }
      } catch (err) {}
      if (cleanUIRequested) applyCleanHostUI();
      if (pipFitRequested) applyPipFitState();
      if (name === 'loadedmetadata' || name === 'play' || name === 'durationchange' || Math.random() < 0.25) {
        collectAndPostCapabilities(v, name === 'loadedmetadata');
      }
      window.top.postMessage({
        type: 'FREEFLIX_VIDEO_EVENT',
        event: name,
        currentTime: cur,
        duration: dur,
        bufferedEnd: isFinite(bufEnd) ? bufEnd : 0,
        volume: typeof v.volume === 'number' ? v.volume : 1,
        muted: !!v.muted,
        paused: !!v.paused,
        ended: !!v.ended,
        playbackRate: v.playbackRate || 1,
        videoWidth: v.videoWidth || 0,
        videoHeight: v.videoHeight || 0
      }, '*');
    } catch (e) {}
  }

  ['play', 'pause', 'seeked', 'ended', 'loadedmetadata', 'durationchange'].forEach(function(evtName) {
    document.addEventListener(evtName, function(e) {
      var target = e.target;
      if (target && target.tagName === 'VIDEO') {
        if (evtName === 'play') playRequestedByHost = false;
        if ((evtName === 'loadedmetadata' || evtName === 'durationchange') && playRequestedByHost && !userPausedByHost && target.paused) {
          playRequestedByHost = false;
          target.play().catch(function() {
            try {
              target.muted = true;
              target.play().then(function() { target.muted = false; }).catch(function() {});
            } catch (err) {}
          });
        }
        postVideoEvent(evtName, target);
      }
    }, true);
  });

  document.addEventListener('timeupdate', function(e) {
    var target = e.target;
    if (target && target.tagName === 'VIDEO') {
      var now = Date.now();
      if (now - lastTimeSent >= 450) {
        lastTimeSent = now;
        postVideoEvent('timeupdate', target);
      }
    }
  }, true);

  // Fallback 1s heartbeat in case custom player wrappers stop event propagation
  setInterval(function() {
    var v = findActiveVideo();
    if (v && (!v.paused || v.ended)) {
      postVideoEvent(v.ended ? 'ended' : 'timeupdate', v);
    }
  }, 1000);

  function startVideoOrWrapper(v) {
    try {
      var jw = findJwPlayer();
      if (jw && typeof jw.play === 'function') {
        var st = jw.getState ? String(jw.getState()).toLowerCase() : '';
        if (st === 'idle' || st === 'paused' || st === '') {
          jw.play(true);
        }
      }
    } catch (e) {}
    if (v && typeof v.play === 'function') {
      v.play().catch(function() {
        try {
          v.muted = true;
          v.play().then(function() { v.muted = false; }).catch(function() {});
        } catch (err) {}
      });
    }
  }

  window.addEventListener('message', function(e) {
    var d = e.data;
    if (!d || d.type !== 'FREEFLIX_VIDEO_CMD') return;
    if (d.command === 'setCleanUI') {
      cleanUIRequested = !!d.value;
      if (cleanUIRequested) {
        applyCleanHostUI();
      } else {
        restoreHiddenHostUI();
      }
    }
    if (d.command === 'setPipFit') {
      pipFitRequested = !!d.value;
      applyPipFitState();
    }
    if (d.command === 'setFit') {
      ensureVideoFitStyle(d.value);
    }
    if (d.command === 'queryCapabilities') {
      collectAndPostCapabilities(findActiveVideo(), true);
    }
    if (d.command === 'setQuality' && typeof d.value === 'number') {
      try {
        var jwQ = findJwPlayer();
        var vjsQ = !jwQ ? findVideoJsPlayer() : null;
        var plyrQ = (!jwQ && !vjsQ) ? findPlyrPlayer() : null;
        if (jwQ && typeof jwQ.setCurrentQuality === 'function') {
          jwQ.setCurrentQuality(d.value < 0 ? 0 : d.value);
        } else if (vjsQ && typeof vjsQ.qualityLevels === 'function') {
          var ql = vjsQ.qualityLevels();
          for (var qi = 0; qi < ql.length; qi++) {
            ql[qi].enabled = (d.value < 0 || qi === d.value);
          }
        } else if (plyrQ) {
          plyrQ.quality = d.value;
        }
        collectAndPostCapabilities(findActiveVideo(), true);
      } catch (e) {}
    }
    if (d.command === 'setSubtitle' && typeof d.value === 'number') {
      try {
        var jwC = findJwPlayer();
        var vSub = findActiveVideo();
        if (jwC && typeof jwC.setCurrentCaptions === 'function') {
          jwC.setCurrentCaptions(d.value < 0 ? 0 : d.value);
        } else if (vSub && vSub.textTracks) {
          for (var ti = 0; ti < vSub.textTracks.length; ti++) {
            vSub.textTracks[ti].mode = (ti === d.value ? 'showing' : 'disabled');
          }
        }
        collectAndPostCapabilities(vSub, true);
      } catch (e) {}
    }
    if (d.command === 'setAudio' && typeof d.value === 'number') {
      try {
        var jwA = findJwPlayer();
        var vAud = findActiveVideo();
        if (jwA && typeof jwA.setCurrentAudioTrack === 'function') {
          jwA.setCurrentAudioTrack(d.value);
        } else if (vAud && vAud.audioTracks) {
          for (var ai = 0; ai < vAud.audioTracks.length; ai++) {
            vAud.audioTracks[ai].enabled = (ai === d.value);
          }
        }
        collectAndPostCapabilities(vAud, true);
      } catch (e) {}
    }
    var v = findActiveVideo();
    if (v) {
      try {
        if (d.command === 'seek' && typeof d.value === 'number' && isFinite(d.value)) {
          var targetPos = Math.max(0, d.value);
          var jwS = findJwPlayer();
          if (jwS && typeof jwS.seek === 'function') {
            jwS.seek(targetPos);
          } else {
            v.currentTime = targetPos;
          }
          postVideoEvent('seeked', v);
        } else if (d.command === 'play') {
          userPausedByHost = false;
          playRequestedByHost = true;
          startVideoOrWrapper(v);
        } else if (d.command === 'pause') {
          userPausedByHost = true;
          playRequestedByHost = false;
          try {
            var jwP = findJwPlayer();
            if (jwP && typeof jwP.pause === 'function') jwP.pause(true);
          } catch (e) {}
          v.pause();
        } else if (d.command === 'setRate' && typeof d.value === 'number') {
          v.playbackRate = d.value;
        } else if (d.command === 'mute') {
          v.muted = !!d.value;
        } else if (d.command === 'setVolume' && typeof d.value === 'number' && isFinite(d.value)) {
          v.volume = Math.max(0, Math.min(1, d.value));
          v.muted = v.volume === 0;
        }
      } catch (err) {}
    } else if (d.command === 'play') {
      userPausedByHost = false;
      playRequestedByHost = true;
      startVideoOrWrapper(null);
      trySafeAutoPlay();
    } else if (d.command === 'pause') {
      userPausedByHost = true;
      playRequestedByHost = false;
    }
    // Forward down to nested iframes (e.g. PrimeWire -> PrimeVid/Filemoon)
    var frames = document.querySelectorAll('iframe');
    for (var i = 0; i < frames.length; i++) {
      try {
        if (frames[i].contentWindow) {
          frames[i].contentWindow.postMessage(d, '*');
        }
      } catch (err) {}
    }
  });

  // Auto-kick initial playback once per embed sub-frame when no active <video> is playing yet
  (function kickInitialPlayback() {
    var attempts = 0;
    var timer = setInterval(function() {
      attempts++;
      if (userPausedByHost || attempts > 16) {
        clearInterval(timer);
        return;
      }
      sweepAllAds();
      var jwK = findJwPlayer();
      var jwState = jwK && jwK.getState ? String(jwK.getState()).toLowerCase() : '';
      var v = findActiveVideo();
      if (v || jwK) {
        if (!userPausedByHost && attempts <= 14) {
          // Click #player-button-container if its ad-gate / play onclick is still attached
          var clickedGate = false;
          var pbcK = document.getElementById('player-button-container');
          if (pbcK && typeof pbcK.onclick === 'function') {
            pbcK.click();
            clickedGate = true;
          }
          // Click any remaining direct-link gate overlay above JWPlayer while paused/idle
          if (!clickedGate) {
            var gateDivs = document.querySelectorAll('div');
            for (var gi = 0; gi < gateDivs.length; gi++) {
              var gd = gateDivs[gi];
              if (typeof gd.onclick === 'function' && gd.id !== 'player-button-container') {
                var gcs = window.getComputedStyle ? window.getComputedStyle(gd) : null;
                var gz = gcs ? parseInt(gcs.zIndex || '0', 10) : 0;
                if (gz >= 9000 && !(gd.innerText || '').trim()) {
                  gd.click();
                  clickedGate = true;
                  break;
                }
              }
            }
          }
          if (!clickedGate && (jwState === 'idle' || jwState === 'paused' || (v && v.paused))) {
            startVideoOrWrapper(v);
          }
        }
        if (v && !v.paused && jwState !== 'idle' && v.currentTime > 0.5) {
          clearInterval(timer);
        }
        return;
      }
      if (!hasVisibleTurnstile()) {
        playRequestedByHost = true;
        trySafeAutoPlay();
      }
    }, 500);
  })();
})();
"#;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .try_init();

    let doh = DohResolver::new(true);
    let http = Client::builder()
        .dns_resolver(Arc::new(doh.clone()))
        .connect_timeout(Duration::from_secs(6))
        .pool_max_idle_per_host(16)
        .pool_idle_timeout(Duration::from_secs(90))
        .tcp_keepalive(Duration::from_secs(60))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
        .build()
        .expect("Failed to initialize reqwest HTTP client");

    let builder = tauri::Builder::default();

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            exit_pip_and_restore(app);
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build());

    builder
        .setup(move |app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .expect("Failed to resolve OS app data directory");
            let db_path = app_data_dir.join("freeflix.db");
            let db = Database::open(&db_path).expect("Failed to open SQLite database");

            let doh_enabled = db
                .get_setting("doh_enabled")
                .ok()
                .flatten()
                .map(|v| v != "false")
                .unwrap_or(true);
            doh.set_enabled(doh_enabled);

            let caches = AppCaches::new();
            let tmdb = TmdbClient::new(http.clone(), db.clone(), caches.clone());
            let intro = IntroClient::new(http.clone(), caches.clone());
            let primewire = PrimeWireClient::new(http.clone(), caches.clone());
            let adblock = AdblockEngine::load_or_init(&app_data_dir);
            let _ = ANDROID_ADBLOCK.set(adblock.clone());
            adblock.spawn_background_refresh(http.clone());

            let tunnel_doh = DohResolver::new(true);
            let tunnel_http = Client::builder()
                .dns_resolver(Arc::new(tunnel_doh))
                .connect_timeout(Duration::from_secs(8))
                .pool_max_idle_per_host(16)
                .pool_idle_timeout(Duration::from_secs(90))
                .tcp_keepalive(Duration::from_secs(60))
                .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
                .build()
                .unwrap_or_else(|_| http.clone());

            let buffer_mb = db
                .get_setting("proxy_buffer_size_mb")
                .ok()
                .flatten()
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(64);

            let proxy = tauri::async_runtime::block_on(start_proxy_server_with_tunnel(
                http.clone(),
                tunnel_http,
                buffer_mb,
            ))
            .expect("Failed to start local HLS proxy server");
            let _ = ANDROID_PROXY_PORT.set(proxy.port);

            let providers =
                ProviderManager::new(http.clone(), db.clone(), caches.clone(), proxy.clone());
            let sync = SyncClient::new(http.clone(), db.clone());

            app.manage(WindowModeState::default());
            app.manage(AppState {
                db,
                caches,
                tmdb,
                intro,
                primewire,
                proxy,
                providers,
                sync,
                http,
                doh: doh.clone(),
            });

            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                // System Tray icon & menu
                let restore_item =
                    MenuItemBuilder::with_id("restore", "Restore FreeFlix").build(app)?;
                let pip_item =
                    MenuItemBuilder::with_id("toggle_pip", "Toggle Mini PiP (Alt+Shift+Z)").build(app)?;
                let hide_item = MenuItemBuilder::with_id("hide_tray", "Hide to Tray").build(app)?;
                let quit_item = MenuItemBuilder::with_id("quit", "Quit FreeFlix").build(app)?;
                let tray_menu = MenuBuilder::new(app)
                    .items(&[&restore_item, &pip_item, &hide_item, &quit_item])
                    .build()?;

                let mut tray_builder = TrayIconBuilder::new()
                    .menu(&tray_menu)
                    .tooltip("FreeFlix")
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, event| match event.id().as_ref() {
                        "restore" => exit_pip_and_restore(app),
                        "toggle_pip" => {
                            if get_pip_mode_flag(app) {
                                exit_pip_and_restore(app);
                            } else {
                                let _ = app.emit("freeflix://toggle-pip-shortcut", ());
                            }
                        }
                        "hide_tray" => hide_to_tray_window(app),
                        "quit" => app.exit(0),
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                        | TrayIconEvent::DoubleClick {
                            button: MouseButton::Left,
                            ..
                        } = event
                        {
                            exit_pip_and_restore(tray.app_handle());
                        }
                    });

                if let Some(icon) = app.default_window_icon().cloned() {
                    tray_builder = tray_builder.icon(icon);
                }
                let _tray = tray_builder.build(app)?;

                // Global Hotkey: Alt+Shift+Z toggles Mini PiP + Tray Mode system-wide
                if let Err(err) =
                    app.global_shortcut()
                        .on_shortcut("Alt+Shift+Z", |app, _shortcut, event| {
                            if event.state() != ShortcutState::Pressed {
                                return;
                            }
                            let (is_pip, is_hidden, debounced) =
                                if let Some(mode) = app.try_state::<WindowModeState>() {
                                    if let Ok(guard) = mode.inner.lock() {
                                        let too_soon = guard
                                            .last_toggle
                                            .map(|t| t.elapsed() < Duration::from_millis(280))
                                            .unwrap_or(false);
                                        (guard.is_pip, guard.is_hidden_to_tray, too_soon)
                                    } else {
                                        (false, false, false)
                                    }
                                } else {
                                    (false, false, false)
                                };
                            if debounced {
                                return;
                            }
                            if is_pip || is_hidden {
                                exit_pip_and_restore(app);
                            } else {
                                let _ = app.emit("freeflix://toggle-pip-shortcut", ());
                            }
                        })
                {
                    tracing::warn!("Could not register global shortcut Alt+Shift+Z: {}", err);
                }

                let main_win = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .title("FreeFlix")
                    .inner_size(1400.0, 860.0)
                    .min_inner_size(1024.0, 640.0)
                    .visible(true)
                    .focused(true)
                    .background_color(tauri::window::Color(11, 11, 11, 255))
                    .additional_browser_args("--autoplay-policy=no-user-gesture-required")
                    .initialization_script_for_all_frames(PLAYER_BRIDGE_SCRIPT)
                    .on_navigation(|url| {
                        let allowed = is_allowed_navigation(url);
                        if !allowed {
                            tracing::warn!("Blocked external WebView navigation: {}", url);
                        }
                        allowed
                    })
                    .on_new_window(|url, _features| {
                        tracing::warn!("Blocked window.open / popup attempt: {}", url);
                        NewWindowResponse::Deny
                    })
                    .build()?;

                let _ = main_win.unminimize();
                let _ = main_win.show();
                let _ = main_win.set_focus();

                let app_handle_for_events = app.handle().clone();
                let win_for_resize = main_win.clone();
                main_win.on_window_event(move |event| match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        if get_pip_mode_flag(&app_handle_for_events) {
                            api.prevent_close();
                            exit_pip_and_restore(&app_handle_for_events);
                        }
                    }
                    WindowEvent::Resized(new_size) => {
                        if new_size.width == 0 || new_size.height == 0 {
                            return;
                        }
                        let resize_target: Option<tauri::PhysicalSize<u32>> =
                            if let Some(mode_state) = app_handle_for_events.try_state::<WindowModeState>()
                            {
                                if let Ok(mut guard) = mode_state.inner.lock() {
                                    if !guard.is_pip {
                                        None
                                    } else if guard
                                        .last_programmatic_resize
                                        .map(|t| t.elapsed() < Duration::from_millis(90))
                                        .unwrap_or(false)
                                    {
                                        guard.last_pip_size = Some(*new_size);
                                        None
                                    } else {
                                        let ratio = guard.pip_aspect.unwrap_or(16.0 / 9.0);
                                        let prev = guard.last_pip_size.unwrap_or(*new_size);
                                        let (target_w, target_h) = if new_size.width == prev.width
                                            && new_size.height != prev.height
                                        {
                                            let h = new_size.height.clamp(130, 960);
                                            let w = ((h as f64) * ratio).round().clamp(240.0, 1600.0)
                                                as u32;
                                            (w, h)
                                        } else {
                                            let w = new_size.width.clamp(240, 1600);
                                            let h = ((w as f64) / ratio).round().clamp(130.0, 960.0)
                                                as u32;
                                            (w, h)
                                        };
                                        if (new_size.width as i32 - target_w as i32).abs() <= 2
                                            && (new_size.height as i32 - target_h as i32).abs() <= 2
                                        {
                                            guard.last_pip_size = Some(*new_size);
                                            None
                                        } else {
                                            let target = tauri::PhysicalSize::new(target_w, target_h);
                                            guard.last_pip_size = Some(target);
                                            guard.last_programmatic_resize = Some(Instant::now());
                                            Some(target)
                                        }
                                    }
                                } else {
                                    None
                                }
                            } else {
                                None
                            };

                        if let Some(target) = resize_target {
                            let _ = win_for_resize.set_size(target);
                        }
                    }
                    _ => {}
                });

                #[cfg(target_os = "windows")]
                install_webview2_adblock(&main_win, adblock);
            }

            #[cfg(any(target_os = "android", target_os = "ios"))]
            {
                let _ = adblock;
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .background_color(tauri::window::Color(11, 11, 11, 255))
                    .initialization_script_for_all_frames(PLAYER_BRIDGE_SCRIPT)
                    .on_navigation(|url| {
                        let allowed = is_allowed_navigation(url);
                        if !allowed {
                            tracing::warn!("Blocked external WebView navigation: {}", url);
                        }
                        allowed
                    })
                    .build()?;
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::update_setting,
            commands::update_settings_batch,
            commands::upsert_watch_progress,
            commands::get_watch_progress,
            commands::get_show_progress,
            commands::list_continue_watching,
            commands::remove_continue_watching,
            commands::list_watchlist,
            commands::add_to_watchlist,
            commands::remove_from_watchlist,
            commands::is_in_watchlist,
            commands::record_watch_history,
            commands::list_watch_history,
            commands::sync_now,
            commands::sync_check_vault_status,
            commands::sync_create_encrypted,
            commands::sync_join_encrypted,
            commands::tmdb_get_home_feed,
            commands::tmdb_search,
            commands::tmdb_discover,
            commands::tmdb_get_genres,
            commands::tmdb_get_details,
            commands::tmdb_get_season,
            commands::clear_caches,
            commands::resolve_streams,
            commands::get_proxy_stats,
            commands::get_media_segments,
            commands::primewire_get_catalog,
            commands::primewire_get_details,
            commands::set_pip_mode,
            commands::set_pip_aspect_ratio,
            commands::get_pip_mode,
            commands::restore_from_tray,
            commands::hide_to_tray,
            commands::get_app_version,
            commands::check_for_updates,
            commands::install_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running FreeFlix Tauri application");
}
