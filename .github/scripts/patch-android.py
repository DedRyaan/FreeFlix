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

    if "android.permission.REQUEST_INSTALL_PACKAGES" not in xml:
        xml = xml.replace(
            '<uses-permission android:name="android.permission.INTERNET" />',
            '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />',
            1,
        )

    if "android.permission.CAMERA" not in xml:
        xml = xml.replace(
            '<uses-permission android:name="android.permission.INTERNET" />',
            '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.CAMERA" />\n    <uses-feature android:name="android.hardware.camera" android:required="false" />',
            1,
        )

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

    if 'android:scheme="freeflix"' not in xml:
        deep_link_filter = (
            '            <intent-filter>\n'
            '                <action android:name="android.intent.action.VIEW" />\n'
            '                <category android:name="android.intent.category.DEFAULT" />\n'
            '                <category android:name="android.intent.category.BROWSABLE" />\n'
            '                <data android:scheme="freeflix" android:host="sync" />\n'
            '            </intent-filter>\n'
            '        </activity>'
        )
        xml = xml.replace("        </activity>", deep_link_filter, 1)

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
import android.graphics.Bitmap
import android.graphics.Color
import android.media.AudioManager
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.util.Rational
import kotlin.math.roundToInt
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import androidx.activity.OnBackPressedCallback
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature

class MainActivity : TauriActivity() {{
  private var attachedWebView: WebView? = null
  private var isAdblockClientAttached: Boolean = false
  private var isDocumentStartScriptInstalled: Boolean = false
  private external fun nativeShouldBlockUrl(url: String, referer: String, requestType: String): Boolean
  private external fun nativeGetProxyPort(): Int
  private external fun nativeGetPlayerBridgeScript(): String
  @Volatile private var ispBypassEnabled: Boolean = false
  private var isImmersivePlayer: Boolean = false
  private var isPlayerActive: Boolean = false
  private var isInPipMode: Boolean = false
  private var isPlaybackPlaying: Boolean = false
  private var pipAspectWidth: Int = 16
  private var pipAspectHeight: Int = 9
  private var customFullscreenContainer: FrameLayout? = null
  private var customViewCallback: WebChromeClient.CustomViewCallback? = null
  private var pendingUpdateApk: File? = null
  private var awaitingInstallPermission: Boolean = false
  @Volatile private var updateDownloadInFlight: Boolean = false
  @Volatile private var pendingSyncCode: String = ""

  override fun onCreate(savedInstanceState: Bundle?) {{
    super.onCreate(savedInstanceState)

    window.decorView.setBackgroundColor(Color.parseColor("#0B0B0B"))
    window.statusBarColor = Color.parseColor("#0B0B0B")
    window.navigationBarColor = Color.parseColor("#0B0B0B")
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
    handleDeepLinkIntent(intent)
  }}

  override fun onNewIntent(intent: Intent) {{
    super.onNewIntent(intent)
    setIntent(intent)
    handleDeepLinkIntent(intent)
  }}

  private fun handleDeepLinkIntent(intent: Intent?) {{
    val data = intent?.data ?: return
    if (data.scheme != "freeflix" || data.host != "sync") return
    val code = data.getQueryParameter("code")?.trim() ?: return
    if (code.length < 12) return
    pendingSyncCode = code
    val escaped = code.replace("\\\\", "\\\\\\\\").replace("'", "\\\\'")
    attachedWebView?.post {{
      attachedWebView?.evaluateJavascript(
        "window.dispatchEvent(new CustomEvent('freeflix:pair-code', {{ detail: {{ code: '$escaped' }} }}));",
        null
      )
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
    if (awaitingInstallPermission && pendingUpdateApk != null) {{
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || packageManager.canRequestPackageInstalls()) {{
        val apk = pendingUpdateApk
        awaitingInstallPermission = false
        pendingUpdateApk = null
        if (apk != null && apk.exists()) {{
          launchApkInstaller(apk)
        }}
      }}
    }}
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
    installAdblockClient(wv)
    if (!isDocumentStartScriptInstalled && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {{
      try {{
        val script = nativeGetPlayerBridgeScript()
        if (script.isNotBlank()) {{
          WebViewCompat.addDocumentStartJavaScript(wv, script, setOf("*"))
          isDocumentStartScriptInstalled = true
        }}
      }} catch (_: Throwable) {{}}
    }}
  }}

  private fun inferRequestType(request: WebResourceRequest, url: String): String {{
    if (request.isForMainFrame) return "document"
    val lower = url.lowercase()
    val path = lower.substringBefore('?')
    if (path.endsWith(".js") || path.endsWith(".mjs")) return "script"
    if (path.endsWith(".css")) return "stylesheet"
    if (path.endsWith(".m3u8") || path.endsWith(".mp4") || path.endsWith(".ts") || path.endsWith(".m4s") || path.endsWith(".webm")) return "media"
    if (path.endsWith(".png") || path.endsWith(".jpg") || path.endsWith(".jpeg") || path.endsWith(".gif") || path.endsWith(".webp") || path.endsWith(".svg")) return "image"
    val accept = (request.requestHeaders?.get("Accept") ?: request.requestHeaders?.get("accept") ?: "").lowercase()
    if (accept.contains("text/html")) return "subdocument"
    if (accept.contains("javascript")) return "script"
    if (accept.contains("text/css")) return "stylesheet"
    return "other"
  }}

  private fun isCaptchaHost(host: String): Boolean {{
    val h = host.lowercase()
    return h == "cloudflare.com" ||
      h.endsWith(".cloudflare.com") ||
      h == "hcaptcha.com" ||
      h.endsWith(".hcaptcha.com") ||
      h == "recaptcha.net" ||
      h.endsWith(".recaptcha.net")
  }}

  private fun proxyViaDohPass(
    targetUrl: String,
    request: WebResourceRequest,
    requestOrigin: String,
  ): WebResourceResponse? {{
    val port = try {{
      nativeGetProxyPort()
    }} catch (_: Throwable) {{
      0
    }}
    if (port <= 0) return null

    return try {{
      val encoded = URLEncoder.encode(targetUrl, "UTF-8")
      val conn = URL("http://127.0.0.1:$port/doh-pass?url=$encoded").openConnection() as HttpURLConnection
      conn.requestMethod = if (request.method.equals("HEAD", ignoreCase = true)) "HEAD" else "GET"
      conn.connectTimeout = 10000
      conn.readTimeout = 20000
      conn.instanceFollowRedirects = false
      conn.useCaches = false

      request.requestHeaders?.forEach {{ (k, v) ->
        val kl = k.lowercase()
        if (
          kl != "host" &&
          kl != "connection" &&
          kl != "content-length" &&
          kl != "accept-encoding" &&
          kl != "if-none-match" &&
          kl != "if-modified-since"
        ) {{
          conn.setRequestProperty(k, v)
        }}
      }}
      val cookie = try {{
        CookieManager.getInstance().getCookie(targetUrl)
      }} catch (_: Throwable) {{
        null
      }}
      if (!cookie.isNullOrBlank()) {{
        conn.setRequestProperty("Cookie", cookie)
      }}

      val rawCode = conn.responseCode
      val stream = try {{
        if (rawCode >= 400) conn.errorStream ?: ByteArrayInputStream(ByteArray(0))
        else conn.inputStream
      }} catch (_: Throwable) {{
        ByteArrayInputStream(ByteArray(0))
      }}

      val cookieManager = try {{
        CookieManager.getInstance()
      }} catch (_: Throwable) {{
        null
      }}
      val respHeaders = linkedMapOf<String, String>()
      conn.headerFields?.forEach {{ (k, values) ->
        if (k != null && !values.isNullOrEmpty()) {{
          if (k.equals("set-cookie", ignoreCase = true)) {{
            values.forEach {{ c ->
              try {{
                cookieManager?.setCookie(targetUrl, c)
              }} catch (_: Throwable) {{}}
            }}
          }} else if (
            !k.equals("transfer-encoding", ignoreCase = true) &&
            !k.equals("connection", ignoreCase = true) &&
            !k.equals("access-control-allow-origin", ignoreCase = true) &&
            !k.equals("access-control-allow-credentials", ignoreCase = true)
          ) {{
            respHeaders[k] = values.joinToString(", ")
          }}
        }}
      }}

      if (requestOrigin.isNotEmpty()) {{
        respHeaders["Access-Control-Allow-Origin"] = requestOrigin
        respHeaders["Access-Control-Allow-Credentials"] = "true"
      }} else {{
        respHeaders["Access-Control-Allow-Origin"] = "*"
      }}

      val rawContentType = conn.contentType ?: "application/octet-stream"
      val mimeType = rawContentType.substringBefore(';').trim().ifEmpty {{ "application/octet-stream" }}
      var encoding: String? = null
      for (part in rawContentType.split(';').drop(1)) {{
        val trimmed = part.trim()
        if (trimmed.startsWith("charset=", ignoreCase = true)) {{
          encoding = trimmed.substring(8).trim().trim('"')
          break
        }}
      }}
      if (encoding == null) {{
        val ml = mimeType.lowercase()
        if (
          ml.startsWith("text/") ||
          ml.contains("javascript") ||
          ml.contains("json") ||
          ml.contains("xml") ||
          ml.contains("mpegurl")
        ) {{
          encoding = "utf-8"
        }}
      }}

      val safeStatus = if (rawCode == 204 || rawCode == 304 || rawCode < 200 || rawCode > 599) 200 else rawCode
      val reason = conn.responseMessage?.takeIf {{ it.isNotBlank() }} ?: "OK"
      WebResourceResponse(mimeType, encoding, safeStatus, reason, respHeaders, stream)
    }} catch (_: Throwable) {{
      null
    }}
  }}

  private fun installAdblockClient(wv: WebView) {{
    if (isAdblockClientAttached || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val origClient = wv.webViewClient
    isAdblockClientAttached = true
    wv.webViewClient = object : WebViewClient() {{
      override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse? {{
        val url = request?.url?.toString()
        if (request != null && url != null && (url.startsWith("http://") || url.startsWith("https://"))) {{
          val host = request.url.host?.lowercase() ?: ""
          if (host != "tauri.localhost" && host != "127.0.0.1" && host != "localhost") {{
            val referer = request.requestHeaders?.get("Referer")
              ?: request.requestHeaders?.get("referer")
              ?: ""
            val reqType = inferRequestType(request, url)
            val blocked = try {{
              nativeShouldBlockUrl(url, referer, reqType)
            }} catch (_: Throwable) {{
              false
            }}
            if (blocked) {{
              return if (reqType == "script") {{
                WebResourceResponse("application/javascript", "utf-8", ByteArrayInputStream("/* blocked */".toByteArray()))
              }} else {{
                WebResourceResponse("text/plain", "utf-8", ByteArrayInputStream(ByteArray(0)))
              }}
            }}
            if (
              ispBypassEnabled &&
              (request.method.equals("GET", ignoreCase = true) || request.method.equals("HEAD", ignoreCase = true)) &&
              !isCaptchaHost(host)
            ) {{
              val reqOrigin = request.requestHeaders?.get("Origin")
                ?: request.requestHeaders?.get("origin")
                ?: ""
              val proxied = proxyViaDohPass(url, request, reqOrigin)
              if (proxied != null) return proxied
            }}
          }}
        }}
        return origClient?.shouldInterceptRequest(view, request)
      }}

      override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {{
        val url = request?.url?.toString() ?: return false
        if (!url.startsWith("http://") && !url.startsWith("https://") && !url.startsWith("about:") && !url.startsWith("blob:") && !url.startsWith("data:")) {{
          return true
        }}
        val host = request.url?.host?.lowercase() ?: ""
        if (request.isForMainFrame && host.isNotEmpty() && host != "tauri.localhost" && host != "127.0.0.1" && host != "localhost") {{
          return true
        }}
        val referer = request.requestHeaders?.get("Referer") ?: ""
        val blocked = try {{
          if (url.startsWith("http")) nativeShouldBlockUrl(url, referer, "subdocument") else false
        }} catch (_: Throwable) {{
          false
        }}
        if (blocked) return true
        return origClient?.shouldOverrideUrlLoading(view, request) ?: false
      }}

      override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {{
        origClient?.onPageStarted(view, url, favicon)
      }}

      override fun onPageFinished(view: WebView?, url: String?) {{
        origClient?.onPageFinished(view, url)
      }}

      override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {{
        origClient?.onReceivedError(view, request, error)
      }}

      override fun onReceivedHttpError(view: WebView?, request: WebResourceRequest?, errorResponse: WebResourceResponse?) {{
        origClient?.onReceivedHttpError(view, request, errorResponse)
      }}

      @SuppressLint("WebViewClientOnReceivedSslError")
      override fun onReceivedSslError(view: WebView?, handler: SslErrorHandler?, error: SslError?) {{
        if (origClient != null) {{
          origClient.onReceivedSslError(view, handler, error)
        }} else {{
          handler?.cancel()
        }}
      }}
    }}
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
      window.statusBarColor = Color.parseColor("#0B0B0B")
      window.navigationBarColor = Color.parseColor("#0B0B0B")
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
        ispBypassEnabled = false
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        applySystemBarVisibility(hide = false)
      }}
    }}
  }}

  private fun emitUpdateProgress(progress: Int, status: String, message: String) {{
    val safeMsg = message
      .replace("\\\\", "\\\\\\\\")
      .replace("'", "\\\\'")
      .replace("\\n", " ")
      .replace("\\r", " ")
    runOnUiThread {{
      attachedWebView?.evaluateJavascript(
        "window.dispatchEvent(new CustomEvent('freeflix:update-progress', {{ detail: {{ progress: $progress, status: '$status', message: '$safeMsg' }} }}));",
        null
      )
    }}
  }}

  private fun launchApkInstaller(apkFile: File) {{
    runOnUiThread {{
      try {{
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !packageManager.canRequestPackageInstalls()) {{
          pendingUpdateApk = apkFile
          awaitingInstallPermission = true
          emitUpdateProgress(
            100,
            "permission",
            "Allow 'Install unknown apps' for FreeFlix to finish updating."
          )
          val permIntent = Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:$packageName")
          )
          permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          startActivity(permIntent)
          return@runOnUiThread
        }}
        val apkUri = FileProvider.getUriForFile(this, "$packageName.fileprovider", apkFile)
        val installIntent = Intent(Intent.ACTION_VIEW).apply {{
          setDataAndType(apkUri, "application/vnd.android.package-archive")
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }}
        emitUpdateProgress(100, "installing", "Opening Android installer...")
        startActivity(installIntent)
      }} catch (e: Exception) {{
        emitUpdateProgress(0, "error", "Installer launch failed: ${{e.message ?: "unknown error"}}")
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
        ispBypassEnabled = false
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        applySystemBarVisibility(hide = false)
      }}
    }}

    @JavascriptInterface
    fun setIspBypassEnabled(enabled: Boolean) {{
      ispBypassEnabled = enabled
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

    @JavascriptInterface
    fun consumePendingSyncCode(): String {{
      val code = pendingSyncCode
      pendingSyncCode = ""
      return code
    }}

    @JavascriptInterface
    fun downloadAndInstallApk(url: String): Boolean {{
      if (!url.startsWith("https://") && !url.startsWith("http://")) {{
        emitUpdateProgress(0, "error", "Invalid APK download URL.")
        return false
      }}
      if (updateDownloadInFlight) {{
        return true
      }}
      updateDownloadInFlight = true
      emitUpdateProgress(0, "downloading", "Connecting to release server...")

      Thread {{
        var conn: HttpURLConnection? = null
        try {{
          var currentUrl = url
          var hops = 0
          while (hops < 6) {{
            conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {{
              instanceFollowRedirects = false
              connectTimeout = 15000
              readTimeout = 30000
              setRequestProperty("User-Agent", "FreeFlix-Android-Updater/1.0")
            }}
            val code = conn.responseCode
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {{
              val loc = conn.getHeaderField("Location") ?: throw IllegalStateException("Redirect missing Location header")
              currentUrl = URL(URL(currentUrl), loc).toString()
              conn.disconnect()
              conn = null
              hops += 1
              continue
            }}
            if (code !in 200..299) {{
              throw IllegalStateException("Download failed with HTTP $code")
            }}
            break
          }}
          val activeConn = conn ?: throw IllegalStateException("Too many redirects while downloading APK")
          val totalBytes = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {{
            activeConn.contentLengthLong
          }} else {{
            activeConn.contentLength.toLong()
          }}
          val updatesDir = File(cacheDir, "updates").apply {{ mkdirs() }}
          val targetFile = File(updatesDir, "FreeFlix-update.apk")
          if (targetFile.exists()) targetFile.delete()

          var downloaded = 0L
          var lastPct = -1
          var lastEmitMs = 0L
          activeConn.inputStream.use {{ input ->
            FileOutputStream(targetFile).use {{ output ->
              val buf = ByteArray(16 * 1024)
              while (true) {{
                val n = input.read(buf)
                if (n <= 0) break
                output.write(buf, 0, n)
                downloaded += n
                val now = System.currentTimeMillis()
                val pct = if (totalBytes > 0L) ((downloaded * 100L) / totalBytes).toInt().coerceIn(0, 99) else 0
                if ((pct >= lastPct + 2 && now - lastEmitMs >= 150L) || now - lastEmitMs >= 500L) {{
                  lastPct = pct
                  lastEmitMs = now
                  val mbDone = String.format("%.1f", downloaded / (1024.0 * 1024.0))
                  val msg = if (totalBytes > 0L) {{
                    val mbTotal = String.format("%.1f", totalBytes / (1024.0 * 1024.0))
                    "Downloading update ($mbDone / $mbTotal MB)..."
                  }} else {{
                    "Downloading update ($mbDone MB)..."
                  }}
                  emitUpdateProgress(pct, "downloading", msg)
                }}
              }}
              output.flush()
            }}
          }}
          if (targetFile.length() < 100_000L) {{
            throw IllegalStateException("Downloaded APK looks incomplete (${{targetFile.length()}} bytes)")
          }}
          launchApkInstaller(targetFile)
        }} catch (e: Exception) {{
          emitUpdateProgress(0, "error", "Update failed: ${{e.message ?: "unknown error"}}")
        }} finally {{
          try {{ conn?.disconnect() }} catch (_: Exception) {{}}
          updateDownloadInFlight = false
        }}
      }}.start()
      return true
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
