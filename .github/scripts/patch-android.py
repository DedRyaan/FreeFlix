#!/usr/bin/env python3
"""Patch Tauri-generated AndroidManifest.xml and MainActivity.kt for FreeFlix."""

import glob
import os
import re
import shutil
import sys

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

    with open(MANIFEST_PATH, "w", encoding="utf-8") as f:
        f.write(xml)
    print(f"Patched {MANIFEST_PATH}")


def find_main_activity() -> str:
    pattern = os.path.join(ANDROID_DIR, "app", "src", "main", "java", "**", "MainActivity.kt")
    matches = glob.glob(pattern, recursive=True)
    if not matches:
        raise FileNotFoundError(f"MainActivity.kt not found under {ANDROID_DIR}")
    return matches[0]


def patch_main_activity() -> None:
    kt_path = find_main_activity()
    with open(kt_path, "r", encoding="utf-8") as f:
        orig = f.read()

    pkg_match = re.search(r"^\s*package\s+([^\s;]+)", orig, re.MULTILINE)
    pkg_line = f"package {pkg_match.group(1)}" if pkg_match else "package com.freeflix.desktop"

    kt_source = f"""{pkg_line}

import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : TauriActivity() {{
  private var attachedWebView: WebView? = null
  private var isImmersivePlayer: Boolean = false

  override fun onCreate(savedInstanceState: Bundle?) {{
    super.onCreate(savedInstanceState)

    window.statusBarColor = Color.parseColor("#0B0B0F")
    window.navigationBarColor = Color.parseColor("#0B0B0F")
    WindowCompat.getInsetsController(window, window.decorView)?.apply {{
      isAppearanceLightStatusBars = false
      isAppearanceLightNavigationBars = false
    }}

    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {{
      override fun handleOnBackPressed() {{
        val wv = findWebView(window.decorView)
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

  override fun onResume() {{
    super.onResume()
    attachBridgeIfNeeded()
    if (isImmersivePlayer) {{
      applySystemBarVisibility(hide = true)
    }}
  }}

  override fun onWindowFocusChanged(hasFocus: Boolean) {{
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus && isImmersivePlayer) {{
      applySystemBarVisibility(hide = true)
    }}
  }}

  override fun onConfigurationChanged(newConfig: Configuration) {{
    super.onConfigurationChanged(newConfig)
    if (isImmersivePlayer) {{
      val isLandscape = newConfig.orientation == Configuration.ORIENTATION_LANDSCAPE
      applySystemBarVisibility(hide = isLandscape)
    }}
  }}

  @SuppressLint("SetJavaScriptEnabled")
  private fun attachBridgeIfNeeded() {{
    val wv = findWebView(window.decorView) ?: return
    if (attachedWebView === wv) return
    attachedWebView = wv
    wv.settings.javaScriptEnabled = true
    wv.settings.domStorageEnabled = true
    wv.settings.mediaPlaybackRequiresUserGesture = false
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
    WindowCompat.setDecorFitsSystemWindows(window, !hide)
    val controller = WindowInsetsControllerCompat(window, window.decorView)
    controller.isAppearanceLightStatusBars = false
    controller.isAppearanceLightNavigationBars = false
    if (hide) {{
      controller.systemBarsBehavior =
        WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      controller.hide(WindowInsetsCompat.Type.systemBars())
    }} else {{
      controller.show(WindowInsetsCompat.Type.systemBars())
    }}
  }}

  inner class FreeFlixAndroidBridge {{
    @JavascriptInterface
    fun isAndroid(): Boolean = true

    @JavascriptInterface
    fun enterFullscreenLandscape() {{
      runOnUiThread {{
        isImmersivePlayer = true
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        applySystemBarVisibility(hide = true)
      }}
    }}

    @JavascriptInterface
    fun enterPortraitPlayer() {{
      runOnUiThread {{
        isImmersivePlayer = false
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT
        applySystemBarVisibility(hide = false)
        // Re-enable sensor rotation shortly after snapping to portrait so user can still tilt to landscape naturally
        window.decorView.postDelayed({{
          if (!isFinishing && !isImmersivePlayer) {{
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
          }}
        }}, 700)
      }}
    }}

    @JavascriptInterface
    fun exitPlayer() {{
      runOnUiThread {{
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
    patch_android_icons()
