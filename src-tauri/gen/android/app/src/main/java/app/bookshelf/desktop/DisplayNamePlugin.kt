package app.bookshelf.desktop

import android.app.Activity
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.provider.Settings
import android.view.HapticFeedbackConstants
import android.view.WindowManager
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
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
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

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

@InvokeArg
class DownloadApkArgs {
    lateinit var url: String
    lateinit var sha256: String
    lateinit var fileName: String
}

@InvokeArg
class InstallApkArgs {
    lateinit var path: String
}

@InvokeArg
class DeleteUpdatesArgs {
    var files: Array<String> = emptyArray()
}

// Release APK names only: no separators, so a name can never leave the updates folder.
private val APK_NAME = Regex("^BookShelf_v[0-9A-Za-z.+-]+_android\\.apk$")
private const val UPDATES_DIR = "updates"

// Before Android 8 there is no per-app "unknown sources" switch to request.
private fun canInstall(activity: Activity) =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.O || activity.packageManager.canRequestPackageInstalls()

/** Native Android actions called by the Rust plugin in src-tauri/src/android.rs. */
@TauriPlugin
class DisplayNamePlugin(private val initialActivity: Activity) : Plugin(initialActivity) {
    private val activity get() = PluginManager.activity as? MainActivity ?: initialActivity as MainActivity
    private var eventChannel: Channel? = null

    // Held while the user is in the "install unknown apps" settings screen.
    private var pendingInstall: Invoke? = null
    private var pendingInstallFile: File? = null

    override fun onResume(activity: AppCompatActivity) {
        if (activity is MainActivity) eventChannel?.let(activity::connectEvents)
        val invoke = pendingInstall ?: return
        val file = pendingInstallFile ?: return
        pendingInstall = null
        pendingInstallFile = null
        if (canInstall(activity)) launchInstaller(invoke, file)
        else invoke.reject("BookShelf was not allowed to install updates")
    }

    private val updatesDir get() = File(activity.cacheDir, UPDATES_DIR)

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

    /** Whether this build can replace itself with a release APK, and whether Android already allows it. */
    @Command
    fun appInfo(invoke: Invoke) {
        val debuggable = (activity.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        invoke.resolve(JSObject()
            .put("debuggable", debuggable)
            .put("canInstall", canInstall(activity)))
    }

    @Command
    fun downloadApk(invoke: Invoke) {
        val args = invoke.parseArgs(DownloadApkArgs::class.java)
        if (!args.url.startsWith("https://")) return invoke.reject("The update must be downloaded over HTTPS")
        if (!APK_NAME.matches(args.fileName)) return invoke.reject("Invalid update file name")
        // Network I/O must stay off the UI thread; the command runs on a Tauri worker already.
        Thread {
            val dir = updatesDir
            val part = File(dir, args.fileName + ".part")
            try {
                dir.mkdirs()
                val target = File(dir, args.fileName)
                // Timeouts must be set before the first request; redirects are followed by hand
                // (GitHub sends release assets to a CDN) so every hop is checked for HTTPS.
                fun open(url: URL) = (url.openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = false
                    connectTimeout = 15_000
                    readTimeout = 30_000
                }
                var connection = open(URL(args.url))
                var hops = 0
                while (connection.responseCode in 301..308 && connection.responseCode != 304 && hops++ < 5) {
                    val next = connection.getHeaderField("Location")
                        ?.let { URL(URL(connection.url.toString()), it) }
                        ?: throw java.io.IOException("Redirect without a location")
                    connection.disconnect()
                    if (next.protocol != "https") throw java.io.IOException("The update redirected to an insecure address")
                    connection = open(next)
                }
                if (connection.responseCode != 200) throw java.io.IOException("Download failed (HTTP ${connection.responseCode})")
                val total = connection.contentLengthLong.takeIf { it > 0 }
                val digest = MessageDigest.getInstance("SHA-256")
                var downloaded = 0L
                var lastSent = 0L
                connection.inputStream.use { input ->
                    part.outputStream().use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            output.write(buffer, 0, read)
                            digest.update(buffer, 0, read)
                            downloaded += read
                            val now = System.currentTimeMillis()
                            if (now - lastSent >= 100) {
                                lastSent = now
                                sendProgress(downloaded, total)
                            }
                        }
                    }
                }
                connection.disconnect()
                sendProgress(downloaded, total ?: downloaded)
                if (total != null && downloaded != total) throw java.io.IOException("The download was cut short")
                val actual = digest.digest().joinToString("") { "%02x".format(it) }
                if (!actual.equals(args.sha256, ignoreCase = true)) {
                    part.delete()
                    return@Thread invoke.reject("The downloaded update does not match its checksum and was discarded")
                }
                target.delete()
                if (!part.renameTo(target)) throw java.io.IOException("Could not save the update")
                // Keep only the newest APK.
                dir.listFiles()?.forEach { if (it.name != target.name) it.delete() }
                invoke.resolve(JSObject().put("path", target.absolutePath))
            } catch (e: Exception) {
                part.delete()
                invoke.reject(e.message ?: "The update could not be downloaded")
            }
        }.start()
    }

    private fun sendProgress(downloaded: Long, total: Long?) {
        val event = JSObject().put("type", "updateProgress").put("downloaded", downloaded)
        total?.let { event.put("total", it) }
        eventChannel?.send(event)
    }

    @Command
    fun installApk(invoke: Invoke) {
        val args = invoke.parseArgs(InstallApkArgs::class.java)
        activity.runOnUiThread {
            val file = File(args.path)
            val inUpdates = try {
                file.canonicalFile.parentFile == updatesDir.canonicalFile
            } catch (_: java.io.IOException) {
                false
            }
            if (!inUpdates || !file.isFile || !APK_NAME.matches(file.name)) {
                invoke.reject("The downloaded update is missing")
                return@runOnUiThread
            }
            if (canInstall(activity)) {
                launchInstaller(invoke, file)
                return@runOnUiThread
            }
            // Continue from onResume once the user comes back from the settings screen.
            pendingInstall?.reject("Cancelled")
            pendingInstall = invoke
            pendingInstallFile = file
            try {
                activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}")))
            } catch (e: Exception) {
                pendingInstall = null
                pendingInstallFile = null
                invoke.reject("Could not open Android's install permission screen")
            }
        }
    }

    private fun launchInstaller(invoke: Invoke, file: File) {
        try {
            val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
            val intent = Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            activity.startActivity(intent)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject(e.message ?: "Could not start the Android installer")
        }
    }

    /** Names of everything in the updates folder, so the frontend can decide what is stale. */
    @Command
    fun listUpdates(invoke: Invoke) {
        val names = updatesDir.list()?.sorted() ?: emptyList()
        invoke.resolve(JSObject().put("files", JSArray(names)))
    }

    @Command
    fun deleteUpdates(invoke: Invoke) {
        val args = invoke.parseArgs(DeleteUpdatesArgs::class.java)
        val dir = updatesDir
        // Plain file names only; anything with a separator is ignored.
        args.files.filter { it == File(it).name }.forEach { File(dir, it).delete() }
        invoke.resolve()
    }
}
