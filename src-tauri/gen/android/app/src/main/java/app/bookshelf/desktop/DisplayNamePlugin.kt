package app.bookshelf.desktop

import android.app.Activity
import android.graphics.Color
import android.net.Uri
import android.provider.OpenableColumns
import android.view.HapticFeedbackConstants
import android.view.WindowManager
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import app.tauri.plugin.PluginManager

@InvokeArg
class DisplayNameArgs {
    lateinit var uri: String
}

@InvokeArg
class AndroidEventArgs {
    lateinit var events: Channel
}

@InvokeArg
class SystemBarArgs {
    lateinit var statusColor: String
    lateinit var navColor: String
    var lightIcons: Boolean = false
}

@InvokeArg
class ToggleArgs {
    var on: Boolean = false
}

@InvokeArg
class HapticArgs {
    lateinit var kind: String
}

/** Native Android actions called by the Rust plugin in src-tauri/src/android.rs. */
@TauriPlugin
class DisplayNamePlugin(private val initialActivity: Activity) : Plugin(initialActivity) {
    private val activity get() = PluginManager.activity as? MainActivity ?: initialActivity as MainActivity
    private var eventChannel: Channel? = null

    override fun onResume(activity: AppCompatActivity) {
        if (activity is MainActivity) eventChannel?.let(activity::connectEvents)
    }

    /** The content provider's human-readable name, since URI paths can be opaque IDs. */
    @Command
    fun getDisplayName(invoke: Invoke) {
        val args = invoke.parseArgs(DisplayNameArgs::class.java)
        var name: String? = null
        try {
            activity.contentResolver
                .query(Uri.parse(args.uri), arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                ?.use { cursor ->
                    val column = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (column >= 0 && cursor.moveToFirst()) name = cursor.getString(column)
                }
        } catch (e: Exception) {
            // No name available (permission expired, provider without names, ...): fall back in Rust.
        }
        val result = JSObject()
        result.put("name", name)
        invoke.resolve(result)
    }

    @Command
    fun connectEvents(invoke: Invoke) {
        val args = invoke.parseArgs(AndroidEventArgs::class.java)
        activity.runOnUiThread {
            eventChannel = args.events
            activity.connectEvents(args.events)
            invoke.resolve()
        }
    }

    @Command
    fun takePendingIntents(invoke: Invoke) {
        activity.runOnUiThread {
            val batches = JSArray(activity.takePendingIntents().map { JSArray(it) })
            invoke.resolve(JSObject().put("batches", batches))
        }
    }

    @Command
    fun setSystemBars(invoke: Invoke) {
        val args = invoke.parseArgs(SystemBarArgs::class.java)
        val status: Int
        val nav: Int
        try {
            status = Color.parseColor(args.statusColor)
            nav = Color.parseColor(args.navColor)
        } catch (_: IllegalArgumentException) {
            invoke.reject("Invalid Android system bar color")
            return
        }
        activity.runOnUiThread {
            activity.setSystemBars(status, nav, args.lightIcons)
            invoke.resolve()
        }
    }

    @Command
    fun setImmersive(invoke: Invoke) {
        val args = invoke.parseArgs(ToggleArgs::class.java)
        activity.runOnUiThread {
            val window = activity.window
            val controller = WindowCompat.getInsetsController(window, window.decorView)
            if (args.on) {
                controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                controller.hide(WindowInsetsCompat.Type.systemBars())
            } else {
                controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_DEFAULT
                controller.show(WindowInsetsCompat.Type.systemBars())
            }
            invoke.resolve()
        }
    }

    @Command
    fun setKeepScreenOn(invoke: Invoke) {
        val args = invoke.parseArgs(ToggleArgs::class.java)
        activity.runOnUiThread {
            if (args.on) activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            invoke.resolve()
        }
    }

    @Command
    fun setVolumeKeys(invoke: Invoke) {
        val args = invoke.parseArgs(ToggleArgs::class.java)
        activity.runOnUiThread {
            activity.volumeKeysEnabled = args.on
            invoke.resolve()
        }
    }

    @Command
    fun haptic(invoke: Invoke) {
        val args = invoke.parseArgs(HapticArgs::class.java)
        activity.runOnUiThread {
            val feedback = if (args.kind == "longPress") HapticFeedbackConstants.LONG_PRESS
            else HapticFeedbackConstants.CLOCK_TICK
            // The default flags honor the system touch feedback setting.
            activity.window.decorView.performHapticFeedback(feedback)
            invoke.resolve()
        }
    }

    @Command
    fun backgroundTask(invoke: Invoke) {
        activity.runOnUiThread {
            activity.moveTaskToBack(true)
            invoke.resolve()
        }
    }
}
