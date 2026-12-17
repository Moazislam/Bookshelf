package app.bookshelf.desktop

import android.content.ContentResolver
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.enableEdgeToEdge
import androidx.core.content.IntentCompat
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import app.tauri.plugin.Channel
import app.tauri.plugin.JSObject
import java.lang.ref.WeakReference
import kotlin.math.roundToInt

private const val PENDING_FILES = "bookshelf.pendingFiles"

private data class SystemBarAppearance(val statusColor: Int, val navColor: Int, val lightIcons: Boolean)

class MainActivity : TauriActivity() {
  companion object {
    private var current = WeakReference<MainActivity>(null)
  }

  private var handedOff = false
  private val pendingFiles = mutableListOf<List<String>>()
  private var events: Channel? = null
  private var barBackgrounds: SystemBarBackgrounds? = null
  private var systemBarAppearance: SystemBarAppearance? = null
  private var readerView: WebView? = null
  var volumeKeysEnabled = false

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    // The PDF reader handles its own gestures. Never magnify the surrounding UI.
    readerView = webView
    webView.settings.apply {
      setSupportZoom(false)
      builtInZoomControls = false
      displayZoomControls = false
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    // Android 17 can relaunch a foreground task with CLEAR_TASK just after the
    // user opens the updated app. Both activities then briefly share one process.
    // Reuse WryActivity's recreation ID so the new activity gets the existing
    // Rust window and the outgoing activity cannot tear it down.
    val previous = current.get()
    if (savedInstanceState == null && intent.flags and Intent.FLAG_ACTIVITY_CLEAR_TASK != 0 &&
      previous != null && !previous.isDestroyed && previous.taskId == taskId) {
      intent.putExtra("__wryActivityId", previous.id)
      previous.handedOff = true
      pendingFiles.addAll(previous.takePendingIntents())
    }
    if (savedInstanceState == null) {
      // Recents, and a launcher start after the app is updated, recreate the task with the
      // intent that first opened it. Its URI grant died with the old process.
      if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0) collectFiles(intent, onlyReadable = true)
    } else {
      savedInstanceState.getBundle(PENDING_FILES)?.let { saved ->
        for (i in 0 until saved.size()) {
          saved.getStringArrayList(i.toString())?.let(pendingFiles::add)
        }
      }
    }
    super.onCreate(savedInstanceState)
    current = WeakReference(this)
  }

  // Both Tao and Wry query this during destruction to retain the native window
  // and WebView callbacks across activity recreation.
  override fun isChangingConfigurations(): Boolean = handedOff || super.isChangingConfigurations()

  override fun onDestroy() {
    if (current.get() === this) current.clear()
    super.onDestroy()
    // Only the replacement may continue running the JS app against this library.
    if (handedOff) readerView?.let { view ->
      (view.parent as? ViewGroup)?.removeView(view)
      view.destroy()
    }
    readerView = null
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    collectFiles(intent)
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    outState.putBundle(PENDING_FILES, Bundle().apply {
      pendingFiles.forEachIndexed { i, paths -> putStringArrayList(i.toString(), ArrayList(paths)) }
    })
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    // Handling fontScale in place keeps the reader open. Apply the new text size without page zoom.
    readerView?.settings?.textZoom = (newConfig.fontScale * 100).roundToInt()
    // enableEdgeToEdge may reapply the OS theme on configuration changes.
    window.decorView.post { systemBarAppearance?.let(::applyBarAppearance) }
  }

  private fun canRead(uri: Uri): Boolean = try {
    if (uri.scheme == ContentResolver.SCHEME_FILE) uri.path?.let { java.io.File(it).canRead() } == true
    else contentResolver.openFileDescriptor(uri, "r")?.use { true } == true
  } catch (_: Exception) {
    false
  }

  private fun collectFiles(intent: Intent, onlyReadable: Boolean = false) {
    val action = intent.action
    if (action != Intent.ACTION_VIEW && action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return
    val uris = linkedSetOf<Uri>()
    intent.data?.let(uris::add)
    // The sending app controls the extras and can supply a malformed parcel.
    try {
      when (action) {
        Intent.ACTION_SEND -> IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)?.let(uris::add)
        Intent.ACTION_SEND_MULTIPLE -> IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
          ?.filterIsInstance<Uri>()?.let(uris::addAll)
      }
    } catch (_: RuntimeException) {
      // ClipData or the data URI may still contain a valid file.
    }
    intent.clipData?.let { clip ->
      for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let(uris::add)
    }
    uris.removeAll { it.scheme != ContentResolver.SCHEME_CONTENT && it.scheme != ContentResolver.SCHEME_FILE }

    if ((intent.flags and Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION) != 0) {
      for (uri in uris) {
        if (uri.scheme != ContentResolver.SCHEME_CONTENT) continue
        try {
          contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        } catch (_: SecurityException) {
          // Many share targets grant only temporary read access.
        }
      }
    }
    if (onlyReadable) uris.removeAll { !canRead(it) }
    if (uris.isEmpty()) return
    pendingFiles.add(uris.map(Uri::toString))
    notifyPendingFiles()
  }

  private fun notifyPendingFiles() {
    if (pendingFiles.isNotEmpty()) events?.send(JSObject().put("type", "intents"))
  }

  fun connectEvents(channel: Channel) {
    if (events === channel) return
    events = channel
    notifyPendingFiles()
  }

  fun takePendingIntents(): List<List<String>> = pendingFiles.toList().also { pendingFiles.clear() }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    val direction = when (event.keyCode) {
      KeyEvent.KEYCODE_VOLUME_DOWN -> "next"
      KeyEvent.KEYCODE_VOLUME_UP -> "prev"
      else -> return super.dispatchKeyEvent(event)
    }
    val channel = events
    if (!volumeKeysEnabled || channel == null) return super.dispatchKeyEvent(event)
    if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
      channel.send(JSObject().put("type", "volumeKey").put("direction", direction))
    }
    return true
  }

  fun setSystemBars(statusColor: Int, navColor: Int, lightIcons: Boolean) {
    // Android 7 can only draw light navigation icons.
    val visibleNavColor = if (Build.VERSION.SDK_INT >= 26 || lightIcons) navColor else Color.BLACK
    val appearance = SystemBarAppearance(statusColor, visibleNavColor, lightIcons)
    systemBarAppearance = appearance
    applyBarAppearance(appearance)

    // Android 15+ enforces transparent system bars. Paint behind the visible
    // insets so the colors work in both gesture and three-button navigation.
    if (Build.VERSION.SDK_INT < 35) return
    val content = findViewById<FrameLayout>(android.R.id.content)
    val backgrounds = barBackgrounds?.takeIf { it.parent === content }
      ?: SystemBarBackgrounds(this).also {
        content.addView(it, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        ViewCompat.requestApplyInsets(it)
        barBackgrounds = it
      }
    backgrounds.update(statusColor, visibleNavColor)
  }

  @Suppress("DEPRECATION")
  private fun applyBarAppearance(appearance: SystemBarAppearance) {
    if (Build.VERSION.SDK_INT < 35) {
      window.statusBarColor = appearance.statusColor
      window.navigationBarColor = appearance.navColor
    }
    if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    controller.isAppearanceLightStatusBars = !appearance.lightIcons
    controller.isAppearanceLightNavigationBars = !appearance.lightIcons
  }
}

private class SystemBarBackgrounds(activity: MainActivity) : View(activity) {
  private var statusColor = Color.TRANSPARENT
  private var navColor = Color.TRANSPARENT
  private var statusInsets = Insets.NONE
  private var navInsets = Insets.NONE
  private val paint = Paint()

  init {
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      statusInsets = insets.getInsets(WindowInsetsCompat.Type.statusBars())
      navInsets = insets.getInsets(WindowInsetsCompat.Type.navigationBars())
      invalidate()
      insets
    }
  }

  fun update(statusColor: Int, navColor: Int) {
    this.statusColor = statusColor
    this.navColor = navColor
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    drawInsets(canvas, statusInsets, statusColor)
    drawInsets(canvas, navInsets, navColor)
  }

  private fun drawInsets(canvas: Canvas, insets: Insets, color: Int) {
    val w = width.toFloat()
    val h = height.toFloat()
    paint.color = color
    if (insets.top > 0) canvas.drawRect(0f, 0f, w, insets.top.toFloat(), paint)
    if (insets.bottom > 0) canvas.drawRect(0f, h - insets.bottom, w, h, paint)
    if (insets.left > 0) canvas.drawRect(0f, 0f, insets.left.toFloat(), h, paint)
    if (insets.right > 0) canvas.drawRect(w - insets.right, 0f, w, h, paint)
  }
}
