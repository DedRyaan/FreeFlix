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

    if "usesCleartextTraffic" in xml:
        xml = re.sub(
            r'android:usesCleartextTraffic="[^"]*"',
            'android:usesCleartextTraffic="true"',
            xml,
        )
    else:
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

    if "android:supportsPictureInPicture=" not in xml:
        xml = xml.replace(
            "<activity",
            '<activity android:supportsPictureInPicture="true"',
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
import android.app.PictureInPictureParams
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.util.Rational
import kotlin.math.roundToInt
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
  private var isInPipMode: Boolean = false
  private var isPlaybackPlaying: Boolean = false
  private var pipAspectWidth: Int = 16
  private var pipAspectHeight: Int = 9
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
        if (isImmersivePlayer || isInPipMode || customFullscreenContainer != null) {{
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

  override fun onPause() {{
    super.onPause()
    val inPip = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) isInPictureInPictureMode else isInPipMode
    if (inPip) {{
      // WryActivity.onPause() pauses WebView timers & media; keep playback alive inside Android PiP
      attachedWebView?.onResume()
      attachedWebView?.resumeTimers()
    }}
  }}

  override fun onResume() {{
    super.onResume()
    attachBridgeIfNeeded()
    if (isImmersivePlayer || isInPipMode || customFullscreenContainer != null) {{
      applySystemBarVisibility(hide = true)
    }}
  }}

  override fun onWindowFocusChanged(hasFocus: Boolean) {{
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus && (isImmersivePlayer || isInPipMode || customFullscreenContainer != null)) {{
      applySystemBarVisibility(hide = true)
    }}
  }}

  override fun onUserLeaveHint() {{
    super.onUserLeaveHint()
    if (isPlayerActive && isPlaybackPlaying && !isInPipMode && canEnterPip()) {{
      triggerNativePip(pipAspectWidth, pipAspectHeight)
    }}
  }}

  @Suppress("DEPRECATION")
  override fun onPictureInPictureModeChanged(
    isInPictureInPictureMode: Boolean,
    newConfig: Configuration
  ) {{
    super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
    isInPipMode = isInPictureInPictureMode
    if (isInPictureInPictureMode) {{
      isImmersivePlayer = true
      applySystemBarVisibility(hide = true)
      attachedWebView?.onResume()
      attachedWebView?.resumeTimers()
    }} else if (isPlayerActive) {{
      val isLandscape = newConfig.orientation == Configuration.ORIENTATION_LANDSCAPE
      isImmersivePlayer = isLandscape
      applySystemBarVisibility(hide = isLandscape)
    }} else {{
      isImmersivePlayer = false
      applySystemBarVisibility(hide = false)
    }}
    attachedWebView?.post {{
      val flag = if (isInPictureInPictureMode) "true" else "false"
      attachedWebView?.evaluateJavascript(
        "window.dispatchEvent(new CustomEvent('freeflix:pip-changed', {{ detail: {{ isPip: $flag }} }}));",
        null
      )
    }}
  }}

  override fun onConfigurationChanged(newConfig: Configuration) {{
    super.onConfigurationChanged(newConfig)
    if (isInPipMode || customFullscreenContainer != null) {{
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

  private fun canEnterPip(): Boolean {{
    return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
      packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)
  }}

  private fun clampedAspectRational(w: Int, h: Int): Rational {{
    val safeW = if (w > 0) w else 16
    val safeH = if (h > 0) h else 9
    val raw = safeW.toDouble() / safeH.toDouble()
    // Android enforces PiP Rational bounds strictly between 1/2.39 and 2.39/1
    val clamped = raw.coerceIn(0.45, 2.35)
    return Rational((clamped * 1000.0).toInt(), 1000)
  }}

  private fun triggerNativePip(aspectW: Int, aspectH: Int): Boolean {{
    if (!canEnterPip() || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {{
      return false
    }}
    return try {{
      pipAspectWidth = if (aspectW > 0) aspectW else 16
      pipAspectHeight = if (aspectH > 0) aspectH else 9
      val builder = PictureInPictureParams.Builder()
        .setAspectRatio(clampedAspectRational(pipAspectWidth, pipAspectHeight))
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {{
        builder.setSeamlessResizeEnabled(true)
      }}
      enterPictureInPictureMode(builder.build())
    }} catch (_: Exception) {{
      false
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
    fun supportsPip(): Boolean = canEnterPip()

    @JavascriptInterface
    fun enterPipMode(aspectWidth: Int, aspectHeight: Int): Boolean {{
      var started = false
      runOnUiThread {{
        isPlayerActive = true
        started = triggerNativePip(aspectWidth, aspectHeight)
      }}
      return started || canEnterPip()
    }}

    @JavascriptInterface
    fun setPlaybackState(playing: Boolean, aspectWidth: Int, aspectHeight: Int) {{
      runOnUiThread {{
        isPlaybackPlaying = playing
        if (aspectWidth > 0 && aspectHeight > 0) {{
          pipAspectWidth = aspectWidth
          pipAspectHeight = aspectHeight
        }}
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && canEnterPip() && isPlayerActive) {{
          try {{
            val params = PictureInPictureParams.Builder()
              .setAspectRatio(clampedAspectRational(pipAspectWidth, pipAspectHeight))
              .setAutoEnterEnabled(playing)
              .setSeamlessResizeEnabled(true)
              .build()
            setPictureInPictureParams(params)
          }} catch (_: Exception) {{}}
        }}
      }}
    }}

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
    fun exitFullscreenToBrowse() {{
      runOnUiThread {{
        if (customFullscreenContainer != null) {{
          hideFullscreenCustomView()
        }}
        isPlayerActive = true
        isImmersivePlayer = false
        window.attributes = window.attributes.apply {{
          screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
        }}
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        applySystemBarVisibility(hide = false)
      }}
    }}

    @JavascriptInterface
    fun getMediaVolume(): Float {{
      return try {{
        val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val maxVol = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
        val curVol = am.getStreamVolume(AudioManager.STREAM_MUSIC).coerceIn(0, maxVol)
        curVol.toFloat() / maxVol.toFloat()
      }} catch (_: Exception) {{
        1.0f
      }}
    }}

    @JavascriptInterface
    fun setMediaVolume(level: Float): Float {{
      val clamped = level.coerceIn(0.0f, 1.0f)
      return try {{
        val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val maxVol = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
        val target = (clamped * maxVol).roundToInt().coerceIn(0, maxVol)
        am.setStreamVolume(AudioManager.STREAM_MUSIC, target, 0)
        target.toFloat() / maxVol.toFloat()
      }} catch (_: Exception) {{
        clamped
      }}
    }}

    @JavascriptInterface
    fun getScreenBrightness(): Float {{
      val cur = window.attributes.screenBrightness
      if (cur >= 0.0f) {{
        return cur.coerceIn(0.01f, 1.0f)
      }}
      return try {{
        val sys = Settings.System.getInt(contentResolver, Settings.System.SCREEN_BRIGHTNESS, 128)
        (sys.toFloat() / 255.0f).coerceIn(0.01f, 1.0f)
      }} catch (_: Exception) {{
        0.5f
      }}
    }}

    @JavascriptInterface
    fun setScreenBrightness(level: Float): Float {{
      val clamped = level.coerceIn(0.01f, 1.0f)
      runOnUiThread {{
        window.attributes = window.attributes.apply {{
          screenBrightness = clamped
        }}
      }}
      return clamped
    }}

    @JavascriptInterface
    fun exitPlayer() {{
      runOnUiThread {{
        if (customFullscreenContainer != null) {{
          hideFullscreenCustomView()
        }}
        isPlayerActive = false
        isPlaybackPlaying = false
        isImmersivePlayer = false
        isInPipMode = false
        window.attributes = window.attributes.apply {{
          screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
        }}
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && canEnterPip()) {{
          try {{
            setPictureInPictureParams(
              PictureInPictureParams.Builder()
                .setAutoEnterEnabled(false)
                .build()
            )
          }} catch (_: Exception) {{}}
        }}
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
