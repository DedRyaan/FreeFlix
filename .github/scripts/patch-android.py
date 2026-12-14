#!/usr/bin/env python3
"""Patch Tauri-generated AndroidManifest.xml, MainActivity.kt, RustWebChromeClient.kt, and icons for FreeFlix."""

import glob
import os
import re
import shutil

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
ANDROID_DIR = os.path.join(ROOT, "src-tauri", "gen", "android")
MANIFEST_PATH = os.path.join(ANDROID_DIR, "app", "src", "main", "AndroidManifest.xml")
ANDROID_RES_DIR = os.path.join(ANDROID_DIR, "app", "src", "main", "res")
ANDROID_ICONS_SRC = os.path.join(ROOT, "src-tauri", "icons", "android")


def patch_manifest() -> None:
    if not os.path.exists(MANIFEST_PATH):
        raise FileNotFoundError(f"AndroidManifest.xml not found at {MANIFEST_PATH}")

    with open(MANIFEST_PATH, "r", encoding="utf-8") as f:
        xml = f.read()

    if "usesCleartextTraffic" not in xml:
        xml = xml.replace(
            "<application",
            '<application android:usesCleartextTraffic="true"',
            1,
        )

    desired_cfg = (
        "orientation|keyboardHidden|keyboard|screenSize|smallestScreenSize|"
        "locale|layoutDirection|fontScale|screenLayout|density|uiMode"
    )
    if "android:configChanges=" in xml:
        xml = re.sub(r'android:configChanges="[^"]*"', f'android:configChanges="{desired_cfg}"', xml)
    else:
        xml = xml.replace(
            "<activity",
            f'<activity android:configChanges="{desired_cfg}"',
            1,
        )

    if "android:windowSoftInputMode=" not in xml:
        xml = xml.replace(
            "<activity",
            '<activity android:windowSoftInputMode="adjustResize"',
            1,
        )

    if "android:screenOrientation=" not in xml:
        xml = xml.replace(
            "<activity",
            '<activity android:screenOrientation="unspecified"',
            1,
        )

    with open(MANIFEST_PATH, "w", encoding="utf-8") as f:
        f.write(xml)
    print(f"Patched {MANIFEST_PATH}")


def find_kotlin_file(filename: str) -> str:
    pattern = os.path.join(ANDROID_DIR, "app", "src", "main", "java", "**", filename)
    matches = glob.glob(pattern, recursive=True)
    if not matches:
        raise FileNotFoundError(f"{filename} not found under {ANDROID_DIR}")
    return matches[0]


def patch_main_activity() -> None:
    kt_path = find_kotlin_file("MainActivity.kt")
    with open(kt_path, "r", encoding="utf-8") as f:
        orig = f.read()

    pkg_match = re.search(r"^\s*package\s+([^\s;]+)", orig, re.MULTILINE)
    pkg_line = f"package {pkg_match.group(1)}" if pkg_match else "package com.freeflix.mobile"

    kt_source = f"""{pkg_line}

import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : TauriActivity() {{
  private var attachedWebView: WebView? = null
  private var isImmersivePlayer: Boolean = false
  private var isPlayerActive: Boolean = false
  private var customFullscreenContainer: FrameLayout? = null
  private var customViewCallback: WebChromeClient.CustomViewCallback? = null

  override fun onCreate(savedInstanceState: Bundle?) {{
    super.onCreate(savedInstanceState)

    window.decorView.setBackgroundColor(Color.parseColor("#0B0B0F"))
    window.statusBarColor = Color.parseColor("#0B0B0F")
    window.navigationBarColor = Color.parseColor("#0B0B0F")
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {{
      window.attributes = window.attributes.apply {{
        layoutInDisplayCutoutMode =
          WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
      }}
    }}

    WindowCompat.setDecorFitsSystemWindows(window, false)
    WindowCompat.getInsetsController(window, window.decorView)?.apply {{
      isAppearanceLightStatusBars = false
      isAppearanceLightNavigationBars = false
    }}

    findViewById<View>(android.R.id.content)?.let {{ contentRoot ->
      ViewCompat.setOnApplyWindowInsetsListener(contentRoot) {{ view, insets ->
        if (isImmersivePlayer || customFullscreenContainer != null) {{
          view.setPadding(0, 0, 0, 0)
        }} else {{
          val bars = insets.getInsets(
            WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
          )
          val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
          view.setPadding(
            bars.left,
            bars.top,
            bars.right,
            maxOf(bars.bottom, ime.bottom)
          )
        }}
        WindowInsetsCompat.CONSUMED
      }}
    }}

    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {{
      override fun handleOnBackPressed() {{
        if (customFullscreenContainer != null) {{
          hideFullscreenCustomView()
          return
        }}
        val wv = attachedWebView ?: findWebView(window.decorView)
        if (wv != null) {{
          wv.evaluateJavascript(
            "(function(){{ if (window.__freeflixCanGoBack) {{ window.dispatchEvent(new CustomEvent('freeflix:back')); return '1'; }} return '0'; }})()"
          ) {{ result ->
            if (result != "\\"1\\"") {{
              moveTaskToBack(true)
            }}
          }}
        }} else {{
          moveTaskToBack(true)
        }}
      }}
    }})

    window.decorView.post {{
      attachBridgeIfNeeded()
    }}
  }}

  override fun onWebViewCreate(webView: WebView) {{
    super.onWebViewCreate(webView)
    attachBridgeTo(webView)
  }}

  override fun onResume() {{
    super.onResume()
    attachBridgeIfNeeded()
    if (isImmersivePlayer || customFullscreenContainer != null) {{
      applySystemBarVisibility(hide = true)
    }}
  }}

  override fun onWindowFocusChanged(hasFocus: Boolean) {{
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus && (isImmersivePlayer || customFullscreenContainer != null)) {{
      applySystemBarVisibility(hide = true)
    }}
  }}

  override fun onConfigurationChanged(newConfig: Configuration) {{
    super.onConfigurationChanged(newConfig)
    if (customFullscreenContainer != null) {{
      applySystemBarVisibility(hide = true)
    }} else if (isPlayerActive) {{
      val isLandscape = newConfig.orientation == Configuration.ORIENTATION_LANDSCAPE
      isImmersivePlayer = isLandscape
      applySystemBarVisibility(hide = isLandscape)
    }}
    attachedWebView?.post {{
      attachedWebView?.evaluateJavascript(
        "window.dispatchEvent(new Event('resize')); window.dispatchEvent(new Event('orientationchange'));",
        null
      )
    }}
  }}

  private fun attachBridgeIfNeeded() {{
    val wv = findWebView(window.decorView) ?: return
    attachBridgeTo(wv)
  }}

  @SuppressLint("SetJavaScriptEnabled")
  private fun attachBridgeTo(wv: WebView) {{
    if (attachedWebView === wv) return
    attachedWebView = wv
    wv.settings.apply {{
      javaScriptEnabled = true
      domStorageEnabled = true
      mediaPlaybackRequiresUserGesture = false
      mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
      useWideViewPort = true
      loadWithOverviewMode = true
      setSupportMultipleWindows(false)
      javaScriptCanOpenWindowsAutomatically = false
    }}
    wv.isHorizontalScrollBarEnabled = false
    wv.overScrollMode = View.OVER_SCROLL_NEVER
    wv.addJavascriptInterface(FreeFlixAndroidBridge(), "FreeFlixAndroid")
  }}

  private fun findWebView(view: View?): WebView? {{
    if (view is WebView) return view
    if (view is ViewGroup) {{
      for (i in 0 until view.childCount) {{
        val found = findWebView(view.getChildAt(i))
        if (found != null) return found
      }}
    }}
    return null
  }}

  private fun applySystemBarVisibility(hide: Boolean) {{
    WindowCompat.setDecorFitsSystemWindows(window, false)
    val controller = WindowInsetsControllerCompat(window, window.decorView)
    controller.isAppearanceLightStatusBars = false
    controller.isAppearanceLightNavigationBars = false
    if (hide) {{
      window.statusBarColor = Color.TRANSPARENT
      window.navigationBarColor = Color.TRANSPARENT
      controller.systemBarsBehavior =
        WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      controller.hide(WindowInsetsCompat.Type.systemBars())
    }} else {{
      window.statusBarColor = Color.parseColor("#0B0B0F")
      window.navigationBarColor = Color.parseColor("#0B0B0F")
      controller.show(WindowInsetsCompat.Type.systemBars())
    }}
    findViewById<View>(android.R.id.content)?.let {{ contentRoot ->
      ViewCompat.requestApplyInsets(contentRoot)
    }}
  }}

  fun showFullscreenCustomView(view: View, callback: WebChromeClient.CustomViewCallback) {{
    runOnUiThread {{
      if (customFullscreenContainer != null) {{
        callback.onCustomViewHidden()
        return@runOnUiThread
      }}
      val decor = window.decorView as? ViewGroup ?: return@runOnUiThread
      val container = FrameLayout(this).apply {{
        setBackgroundColor(Color.BLACK)
        addView(
          view,
          ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
          )
        )
      }}
      decor.addView(
        container,
        ViewGroup.LayoutParams(
          ViewGroup.LayoutParams.MATCH_PARENT,
          ViewGroup.LayoutParams.MATCH_PARENT
        )
      )
      customFullscreenContainer = container
      customViewCallback = callback
      isImmersivePlayer = true
      window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
      applySystemBarVisibility(hide = true)
    }}
  }}

  fun hideFullscreenCustomView() {{
    runOnUiThread {{
      val container = customFullscreenContainer
      val cb = customViewCallback
      customFullscreenContainer = null
      customViewCallback = null
      if (container != null) {{
        (window.decorView as? ViewGroup)?.removeView(container)
      }}
      try {{
        cb?.onCustomViewHidden()
      }} catch (_: Exception) {{}}
      if (isPlayerActive) {{
        val isLandscape = resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
        isImmersivePlayer = isLandscape
        applySystemBarVisibility(hide = isLandscape)
      }} else {{
        isImmersivePlayer = false
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        applySystemBarVisibility(hide = false)
      }}
    }}
  }}

  inner class FreeFlixAndroidBridge {{
    @JavascriptInterface
    fun isAndroid(): Boolean = true

    @JavascriptInterface
    fun enterFullscreenLandscape() {{
      runOnUiThread {{
        isPlayerActive = true
        isImmersivePlayer = true
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        applySystemBarVisibility(hide = true)
        window.decorView.postDelayed({{
          if (!isFinishing && isImmersivePlayer) {{
            applySystemBarVisibility(hide = true)
          }}
        }}, 180)
        window.decorView.postDelayed({{
          if (!isFinishing && isImmersivePlayer) {{
            applySystemBarVisibility(hide = true)
          }}
        }}, 500)
      }}
    }}

    @JavascriptInterface
    fun enterPortraitPlayer() {{
      runOnUiThread {{
        isPlayerActive = true
        isImmersivePlayer = false
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
        applySystemBarVisibility(hide = false)
        // Re-enable natural sensor rotation after snapping to portrait
        window.decorView.postDelayed({{
          if (!isFinishing && !isImmersivePlayer) {{
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
          }}
        }}, 800)
      }}
    }}

    @JavascriptInterface
    fun exitPlayer() {{
      runOnUiThread {{
        if (customFullscreenContainer != null) {{
          hideFullscreenCustomView()
        }}
        isPlayerActive = false
        isImmersivePlayer = false
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        applySystemBarVisibility(hide = false)
      }}
    }}

    @JavascriptInterface
    fun finishApp() {{
      runOnUiThread {{
        moveTaskToBack(true)
      }}
    }}

    @JavascriptInterface
    fun openExternalUrl(url: String) {{
      runOnUiThread {{
        try {{
          val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
          startActivity(intent)
        }} catch (_: Exception) {{}}
      }}
    }}
  }}
}}
"""

    with open(kt_path, "w", encoding="utf-8") as f:
        f.write(kt_source)
    print(f"Patched {kt_path}")


def patch_web_chrome_client() -> None:
    try:
        chrome_path = find_kotlin_file("RustWebChromeClient.kt")
    except FileNotFoundError as exc:
        print(f"Skipping RustWebChromeClient patch: {exc}")
        return

    with open(chrome_path, "r", encoding="utf-8") as f:
        src = f.read()

    new_show = """  override fun onShowCustomView(view: View, callback: CustomViewCallback) {
    if (activity is MainActivity) {
      activity.showFullscreenCustomView(view, callback)
      return
    }
    callback.onCustomViewHidden()
    super.onShowCustomView(view, callback)
  }"""

    new_hide = """  override fun onHideCustomView() {
    if (activity is MainActivity) {
      activity.hideFullscreenCustomView()
      return
    }
    super.onHideCustomView()
  }"""

    patched = re.sub(
        r"  override fun onShowCustomView\(view: View, callback: CustomViewCallback\) \{[\s\S]*?\n  \}",
        new_show,
        src,
        count=1,
    )
    patched = re.sub(
        r"  override fun onHideCustomView\(\) \{[\s\S]*?\n  \}",
        new_hide,
        patched,
        count=1,
    )

    if patched != src:
        with open(chrome_path, "w", encoding="utf-8") as f:
            f.write(patched)
        print(f"Patched {chrome_path} for HTML5 video fullscreen")
    else:
        print(f"Warning: onShowCustomView/onHideCustomView pattern not matched in {chrome_path}")


def patch_android_icons() -> None:
    if not os.path.isdir(ANDROID_ICONS_SRC):
        print(f"No android icons directory at {ANDROID_ICONS_SRC}, skipping icon copy")
        return

    for root, _dirs, files in os.walk(ANDROID_ICONS_SRC):
        rel = os.path.relpath(root, ANDROID_ICONS_SRC)
        dest_dir = os.path.join(ANDROID_RES_DIR, rel)
        os.makedirs(dest_dir, exist_ok=True)
        for fname in files:
            src_file = os.path.join(root, fname)
            dst_file = os.path.join(dest_dir, fname)
            shutil.copy2(src_file, dst_file)

    anydpi_dir = os.path.join(ANDROID_RES_DIR, "mipmap-anydpi-v26")
    os.makedirs(anydpi_dir, exist_ok=True)
    adaptive_xml = """<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
  <background android:drawable="@color/ic_launcher_background"/>
</adaptive-icon>
"""
    for fname in ("ic_launcher.xml", "ic_launcher_round.xml"):
        with open(os.path.join(anydpi_dir, fname), "w", encoding="utf-8") as f:
            f.write(adaptive_xml)

    values_dir = os.path.join(ANDROID_RES_DIR, "values")
    os.makedirs(values_dir, exist_ok=True)
    with open(os.path.join(values_dir, "ic_launcher_background.xml"), "w", encoding="utf-8") as f:
        f.write(
            '<?xml version="1.0" encoding="utf-8"?>\n'
            '<resources>\n'
            '  <color name="ic_launcher_background">#0B0B0F</color>\n'
            '</resources>\n'
        )
    print(f"Synced FreeFlix adaptive icons into {ANDROID_RES_DIR}")


if __name__ == "__main__":
    patch_manifest()
    patch_main_activity()
    patch_web_chrome_client()
    patch_android_icons()
