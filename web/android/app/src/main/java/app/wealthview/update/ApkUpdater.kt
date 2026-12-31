package app.wealthview.update

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.webkit.CookieManager
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.util.concurrent.Executors

/**
 * In-app update of the sideloaded APK (DESIGN.md 2.9). JavaScript side: web/src/update/apkUpdater.ts.
 * download({ versionCode, sha256, size }) fetches <server of this app>/api/app/android/apk/<versionCode> with the WebView
 * session cookie into cache/updates/ and verifies the checksum and that it is an update of this very app (ApkCheck.kt);
 * install() hands the verified file to the Android installer, which checks the signature again.
 */
@CapacitorPlugin(name = "ApkUpdater")
class ApkUpdaterPlugin : Plugin() {
    private class Downloaded(val file: File, val sha256: String)

    companion object {
        // One worker for the whole app process, so a plugin of a recreated activity never downloads in parallel
        // into the same files.
        private val worker = Executors.newSingleThreadExecutor()
    }

    @Volatile
    private var downloaded: Downloaded? = null

    @PluginMethod
    fun download(call: PluginCall) {
        val request = try {
            DownloadRequest.of(call.data.opt("versionCode"), call.data.opt("sha256"), call.data.opt("size"), bridge.serverUrl)
        } catch (error: UpdateException) {
            return call.reject(error.message, error.code)
        }
        val folder = File(context.cacheDir, "updates")
        val target = File(folder, "wealthview-${request.versionCode}.apk")
        val cookie = CookieManager.getInstance().getCookie(request.url.toString())
        worker.execute {
            try {
                downloaded = null
                // Only downloaded updates live here: drop older ones.
                folder.listFiles()?.forEach { it.delete() }
                // One event per whole percent (per MB when the size is unknown), not one per read.
                var lastStep = -1L
                ApkDownload().run(request.url, cookie, request.sha256, request.size, target) { done, total ->
                    val step = if (total > 0) done * 100 / total else done / 1_048_576
                    if (step != lastStep) {
                        lastStep = step
                        notifyListeners("downloadProgress", JSObject().put("downloaded", done).put("total", total))
                    }
                }
                problemOf(updateIn(context.packageManager, target), installedApp(context), request.versionCode)?.let {
                    target.delete()
                    throw it
                }
                downloaded = Downloaded(target, request.sha256)
                call.resolve()
            } catch (error: UpdateException) {
                call.reject(error.message, error.code)
            } catch (error: Exception) {
                call.reject("Download failed: ${error.message}", "io")
            }
        }
    }

    @PluginMethod
    fun install(call: PluginCall) {
        if (downloaded == null) return call.reject("Download the update first", "not_downloaded")
        if (!context.packageManager.canRequestPackageInstalls()) {
            // Android asks once per app ("Allow from this source"); the call continues in installPermissionResult.
            val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
            try {
                startActivityForResult(call, intent, "installPermissionResult")
            } catch (error: Exception) {
                call.reject("Could not open the install permission setting: ${error.message}", "install_failed")
            }
            return
        }
        startInstaller(call)
    }

    @ActivityCallback
    private fun installPermissionResult(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        if (!context.packageManager.canRequestPackageInstalls()) {
            return call.reject("Installing updates is not allowed for WealthView", "permission_denied")
        }
        startInstaller(call)
    }

    private fun startInstaller(call: PluginCall) {
        val apk = downloaded ?: return call.reject("Download the update first", "not_downloaded")
        worker.execute {
            try {
                // Checked again right before the installer gets the file.
                if (!apk.file.isFile || sha256Of(apk.file) != apk.sha256) {
                    downloaded = null
                    return@execute call.reject("The downloaded update changed; download it again", "checksum")
                }
                val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", apk.file)
                val intent = Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                activity.runOnUiThread {
                    try {
                        context.startActivity(intent)
                        call.resolve()
                    } catch (error: Exception) {
                        call.reject("Could not open the Android installer: ${error.message}", "install_failed")
                    }
                }
            } catch (error: Exception) {
                call.reject("Could not prepare the installation: ${error.message}", "install_failed")
            }
        }
    }
}
