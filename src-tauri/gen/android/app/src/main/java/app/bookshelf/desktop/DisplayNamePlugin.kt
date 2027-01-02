package app.bookshelf.desktop

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.provider.Settings
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.view.HapticFeedbackConstants
import android.view.WindowManager
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import app.tauri.plugin.PluginManager
import java.io.File
import java.io.FileNotFoundException
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.Locale

// Some document providers reject "wt". Plain "w" need not truncate, so an
// existing file or an unknown size cannot safely use that fallback.
internal fun openExportStream(open: (String) -> OutputStream?, size: () -> Long?): OutputStream {
    val stream = try {
        open("wt")
    } catch (e: Exception) {
        if (e !is FileNotFoundException && e !is IllegalArgumentException && e !is UnsupportedOperationException) throw e
        if (size() != 0L) throw e
        open("w")
    }
    return stream ?: error("Could not open the selected file")
}

@InvokeArg
class DisplayNameArgs {
    lateinit var uri: String
}

@InvokeArg
class SaveExportArgs {
    lateinit var uri: String
    lateinit var name: String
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

@InvokeArg
class SpeechArgs {
    lateinit var utteranceId: String
    lateinit var text: String
    var voiceId: String? = null
    var lang: String? = null
    var rate: Float = 1f
}

@InvokeArg
class StopSpeechArgs {
    lateinit var utteranceId: String
}

// Release APK names only: no separators, so a name can never leave the updates folder.
private val APK_NAME = Regex("^BookShelf_v[0-9A-Za-z.+-]+_android\\.apk$")
private const val UPDATES_DIR = "updates"

// Before Android 8 there is no per-app "unknown sources" switch to request.
private fun canInstall(activity: Activity) =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.O || activity.packageManager.canRequestPackageInstalls()

private const val LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"

/** Native Android actions called by the Rust plugin in src-tauri/src/android.rs. */
@TauriPlugin(permissions = [Permission(strings = [LOCAL_NETWORK], alias = "localNetwork")])
class DisplayNamePlugin(private val initialActivity: Activity) : Plugin(initialActivity) {
    private val activity get() = PluginManager.activity as? MainActivity ?: initialActivity as MainActivity
    private var eventChannel: Channel? = null

    @Command
    fun deviceModel(invoke: Invoke) {
        invoke.resolve(JSObject().apply { put("model", Build.MODEL) })
    }

    private fun networkGranted() = Build.VERSION.SDK_INT < 37 ||
        activity.checkSelfPermission(LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED

    @Command
    fun localNetworkPermission(invoke: Invoke) {
        if (!networkGranted() && invoke.parseArgs(ToggleArgs::class.java).on) {
            requestPermissionForAlias("localNetwork", invoke, "localNetworkResult")
        } else {
            localNetworkResult(invoke)
        }
    }

    @PermissionCallback
    fun localNetworkResult(invoke: Invoke) {
        val status = when {
            networkGranted() -> "granted"
            activity.shouldShowRequestPermissionRationale(LOCAL_NETWORK) -> "denied"
            else -> "blocked"
        }
        invoke.resolve(JSObject().apply { put("status", status) })
    }

    // The native plugin runs commands on the UI thread. Reference counting
    // allows a manual search and a scheduled lookup to overlap.
    private var multicast: WifiManager.MulticastLock? = null

    @Command
    fun discoveryMulticast(invoke: Invoke) {
        try {
            if (invoke.parseArgs(ToggleArgs::class.java).on) {
                val wifi = activity.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
                val lock = multicast ?: wifi.createMulticastLock("BookShelf discovery").apply {
                    setReferenceCounted(true)
                }
                lock.acquire()
                multicast = lock
            } else {
                multicast?.takeIf { it.isHeld }?.release()
            }
            invoke.resolve()
        } catch (_: Exception) {
            invoke.reject("Wi-Fi discovery is unavailable.")
        }
    }

    private val speechHandler = Handler(Looper.getMainLooper())
    private var speechEngine: TextToSpeech? = null
    private var speechOwner: MainActivity? = null
    private var speechInitTimeout: Runnable? = null
    private val speechWaiters = mutableListOf<(TextToSpeech?) -> Unit>()
    private var speechUtterance: String? = null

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

    override fun onDestroy(activity: AppCompatActivity) {
        if (activity === speechOwner) releaseSpeech()
    }

    private val updatesDir get() = File(activity.cacheDir, UPDATES_DIR)

    @Command
    fun saveExport(invoke: Invoke) {
        val args = invoke.parseArgs(SaveExportArgs::class.java)
        val uri = Uri.parse(args.uri)
        if (uri.scheme != "content" || !Regex("export-[0-9a-f-]{36}[.](zip|txt)").matches(args.name)) {
            invoke.reject("Invalid export destination or temporary file")
            return
        }
        val resolver = activity.contentResolver
        val source = File(activity.applicationInfo.dataDir, "tmp/${args.name}")
        Thread {
            try {
                source.inputStream().use { input ->
                    // Closing the provider stream publishes the completed size to Downloads.
                    val output = openExportStream(
                        open = { mode -> resolver.openOutputStream(uri, mode) },
                        size = { resolver.openFileDescriptor(uri, "r")?.use { it.statSize } },
                    )
                    output.use { input.copyTo(it) }
                }
                invoke.resolve()
            } catch (e: Exception) {
                invoke.reject(e.message ?: "Could not write the selected file")
            }
        }.start()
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
    fun ttsVoices(invoke: Invoke) = withSpeech(invoke) { engine ->
        val defaultVoice = engine.defaultVoice?.name
        val voices = availableSpeechVoices(engine).map { voice ->
            JSObject()
                .put("id", voice.name)
                .put("name", voice.name)
                .put("lang", voice.locale.toLanguageTag())
                .put("default", voice.name == defaultVoice)
        }
        invoke.resolve(JSObject().put("voices", JSArray(voices)))
    }

    @Command
    fun ttsSpeak(invoke: Invoke) {
        val args = invoke.parseArgs(SpeechArgs::class.java)
        if (args.text.isBlank() || args.text.length > TextToSpeech.getMaxSpeechInputLength()) {
            invoke.reject("This passage is outside Android's speech length limit")
            return
        }
        if (!args.rate.isFinite() || args.rate <= 0f) {
            invoke.reject("Android speech requires a positive playback speed")
            return
        }
        withSpeech(invoke) { engine ->
            if (eventChannel == null) {
                invoke.reject("Android text-to-speech is unavailable")
                return@withSpeech
            }
            val voices = availableSpeechVoices(engine)
            val language = args.lang?.let(Locale::forLanguageTag)
            val defaultVoice = engine.defaultVoice?.name
            val voice = voices.firstOrNull { it.name == args.voiceId }
                ?: voices.firstOrNull { it.locale == language }
                ?: voices.firstOrNull { it.locale.language == language?.language }
                ?: voices.firstOrNull { it.name == defaultVoice }
                ?: voices.firstOrNull()
            if (voice == null) {
                invoke.reject("Install an Android speech voice to use read aloud")
                return@withSpeech
            }
            if (engine.setVoice(voice) != TextToSpeech.SUCCESS) {
                invoke.reject("Android could not select the speech voice")
                return@withSpeech
            }
            if (engine.setSpeechRate(args.rate) != TextToSpeech.SUCCESS) {
                invoke.reject("Android could not set the speech speed")
                return@withSpeech
            }
            speechUtterance = args.utteranceId
            if (engine.speak(args.text, TextToSpeech.QUEUE_FLUSH, null, args.utteranceId) == TextToSpeech.SUCCESS) {
                invoke.resolve()
            } else {
                speechUtterance = null
                invoke.reject("Android could not start read aloud")
            }
        }
    }

    @Command
    fun ttsStop(invoke: Invoke) {
        val args = invoke.parseArgs(StopSpeechArgs::class.java)
        speechHandler.post {
            if (speechUtterance == args.utteranceId) {
                speechUtterance = null
                val stopped = runCatching { speechEngine?.stop() == TextToSpeech.SUCCESS }.getOrDefault(false)
                if (!stopped) {
                    releaseSpeech()
                    invoke.reject("Android could not stop read aloud")
                    return@post
                }
            }
            invoke.resolve()
        }
    }

    private fun availableSpeechVoices(engine: TextToSpeech): List<Voice> = engine.voices.orEmpty()
        .filterNot { TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED in it.features.orEmpty() }
        .sortedWith(compareBy({ it.isNetworkConnectionRequired }, { it.locale.toLanguageTag() }, { it.name }))

    private fun withSpeech(invoke: Invoke, action: (TextToSpeech) -> Unit) {
        val host = activity
        host.runOnUiThread {
            if (host.isDestroyed) {
                invoke.reject("Android text-to-speech is unavailable")
                return@runOnUiThread
            }
            if (speechOwner != null && speechOwner !== host) releaseSpeech()
            val perform = { engine: TextToSpeech? ->
                if (engine == null) invoke.reject("Android text-to-speech is unavailable")
                else try {
                    action(engine)
                } catch (_: RuntimeException) {
                    invoke.reject("Android text-to-speech failed")
                }
            }
            val engine = speechEngine
            if (engine != null && speechInitTimeout == null) {
                perform(engine)
                return@runOnUiThread
            }
            speechWaiters.add(perform)
            if (speechInitTimeout != null) return@runOnUiThread

            val timeout = Runnable(::releaseSpeech)
            speechOwner = host
            speechInitTimeout = timeout
            try {
                speechEngine = TextToSpeech(host.applicationContext) { status ->
                    // Even an immediate init failure must wait for the constructor to return.
                    speechHandler.post {
                        if (speechInitTimeout === timeout) finishSpeechInit(status)
                    }
                }
                speechHandler.postDelayed(timeout, 8000)
            } catch (_: RuntimeException) {
                releaseSpeech()
            }
        }
    }

    private fun finishSpeechInit(status: Int) {
        val engine = speechEngine
        if (status != TextToSpeech.SUCCESS || engine == null ||
            engine.setOnUtteranceProgressListener(speechProgress) != TextToSpeech.SUCCESS
        ) {
            releaseSpeech()
            return
        }
        speechInitTimeout?.let(speechHandler::removeCallbacks)
        speechInitTimeout = null
        finishSpeechWaiters(engine)
    }

    private fun releaseSpeech() {
        speechInitTimeout?.let(speechHandler::removeCallbacks)
        speechInitTimeout = null
        speechUtterance = null
        speechOwner = null
        val engine = speechEngine
        speechEngine = null
        if (engine != null) {
            runCatching { engine.stop() }
            runCatching { engine.shutdown() }
        }
        finishSpeechWaiters(null)
    }

    private fun finishSpeechWaiters(engine: TextToSpeech?) {
        val waiters = speechWaiters.toList()
        speechWaiters.clear()
        waiters.forEach { it(engine) }
    }

    private val speechProgress = object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String) = reportSpeech(utteranceId, "start")
        override fun onDone(utteranceId: String) = reportSpeech(utteranceId, "end")

        @Deprecated("Used by older Android speech engines")
        override fun onError(utteranceId: String) = reportSpeech(utteranceId, "error", "Android could not read this passage aloud")

        override fun onError(utteranceId: String, errorCode: Int) {
            val message = when (errorCode) {
                TextToSpeech.ERROR_NETWORK, TextToSpeech.ERROR_NETWORK_TIMEOUT -> "The Android speech voice could not connect"
                TextToSpeech.ERROR_NOT_INSTALLED_YET -> "The Android speech voice is still downloading"
                else -> "Android could not read this passage aloud"
            }
            reportSpeech(utteranceId, "error", message)
        }

        override fun onStop(utteranceId: String, interrupted: Boolean) =
            reportSpeech(utteranceId, "error", "Android interrupted read aloud")
    }

    private fun reportSpeech(id: String, status: String, message: String? = null) {
        speechHandler.post {
            if (speechUtterance != id) return@post
            if (status != "start") speechUtterance = null
            val event = JSObject().put("type", "ttsProgress").put("id", id).put("status", status)
            message?.let { event.put("message", it) }
            eventChannel?.send(event)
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

    @Suppress("DEPRECATION")
    private fun isBookShelfUpdate(file: File): Boolean {
        val packageManager = activity.packageManager
        val packageName = activity.packageName
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageManager.GET_SIGNING_CERTIFICATES
        } else {
            PackageManager.GET_SIGNATURES
        }
        // Android 9 and 10 only collect archive certificates when GET_SIGNATURES is set.
        val archiveFlags = flags or PackageManager.GET_SIGNATURES
        val archive = packageManager.getPackageArchiveInfo(file.absolutePath, archiveFlags) ?: return false
        if (archive.packageName != packageName) return false
        val installed = packageManager.getPackageInfo(packageName, flags)

        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val installedSigners = installed.signingInfo?.apkContentsSigners.orEmpty().toSet()
            archive.longVersionCode > installed.longVersionCode && installedSigners.isNotEmpty() &&
                archive.signingInfo?.apkContentsSigners.orEmpty().toSet() == installedSigners
        } else {
            val installedSigners = installed.signatures.orEmpty().toSet()
            archive.versionCode > installed.versionCode && installedSigners.isNotEmpty() &&
                archive.signatures.orEmpty().toSet() == installedSigners
        }
    }

    private fun launchInstaller(invoke: Invoke, file: File) {
        // Reading and verifying the APK can take time, so keep it off the UI thread.
        Thread {
            val validUpdate = try {
                isBookShelfUpdate(file)
            } catch (_: Exception) {
                false
            }
            if (!validUpdate) {
                file.delete()
                return@Thread invoke.reject("This update file isn't a BookShelf update.")
            }
            activity.runOnUiThread {
                try {
                    val host = activity
                    val uri = FileProvider.getUriForFile(host, "${host.packageName}.fileprovider", file)
                    val intent = Intent(Intent.ACTION_VIEW)
                        .setDataAndType(uri, "application/vnd.android.package-archive")
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    host.startActivity(intent)
                    invoke.resolve()
                } catch (e: Exception) {
                    invoke.reject(e.message ?: "Could not start the Android installer")
                }
            }
        }.start()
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
