package app.wealthview

import android.app.Activity
import android.app.DownloadManager
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.webkit.CookieManager
import android.webkit.DownloadListener
import android.widget.Toast
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLDecoder
import kotlin.concurrent.thread

/**
 * Files of our server (papers for the taxes, PDF, CSV, zip): a WebView cannot keep or show them. They go to the Downloads of
 * the phone, and each opens in the program for it once it is there. The app fetches them itself: since Android 17 the
 * download service of the phone reaches no server in the home network and accepts no certificate authority of one's own.
 */
class Downloads(private val activity: Activity, private val serverUrl: String) : DownloadListener {
    override fun onDownloadStart(url: String, userAgent: String?, disposition: String?, type: String?, length: Long) {
        // The login goes to our own server only.
        if (!url.startsWith("$serverUrl/")) return
        val name = fileNameOf(disposition) ?: return
        val login = CookieManager.getInstance().getCookie(url).orEmpty()
        val mime = type?.substringBefore(';')?.trim()?.ifEmpty { null } ?: "application/octet-stream"
        thread {
            val file = runCatching { save(name, mime) { fetchFile(URL(url), login, it) } }.getOrNull()
            activity.runOnUiThread { if (file == null) say(R.string.download_failed) else open(file, mime) }
        }
    }

    private fun save(name: String, type: String, write: (OutputStream) -> Unit): Uri? {
        val files = activity.contentResolver
        // Before Android 10 the shared folder needs a permission; the app's own one does not, and the phone lists the file.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            val file = File(activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), name)
            file.outputStream().use(write)
            val manager = activity.getSystemService(DownloadManager::class.java)
            return manager.getUriForDownloadedFile(manager.addCompletedDownload(name, name, true, type, file.path, file.length(), true))
        }
        val about = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, type)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val file = files.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, about) ?: return null
        try {
            files.openOutputStream(file)!!.use(write)
        } catch (error: Exception) {
            // Never half a file.
            files.delete(file, null, null)
            throw error
        }
        files.update(file, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
        return file
    }

    private fun open(file: Uri, type: String) {
        val intent = Intent(Intent.ACTION_VIEW).setDataAndType(file, type).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        // No program for it on this phone.
        runCatching { activity.startActivity(intent) }.onFailure { say(R.string.downloaded) }
    }

    private fun say(text: Int) = Toast.makeText(activity, text, Toast.LENGTH_LONG).show()
}

/** Writes a file of our server to `target`. Follows no redirect: the login goes nowhere else. `open` is replaceable for tests. */
fun fetchFile(url: URL, login: String, target: OutputStream, open: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection }) {
    val connection = open(url)
    try {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 15_000
        // A PDF or a zip is made when it is asked for.
        connection.readTimeout = 120_000
        connection.setRequestProperty("Cookie", login)
        if (connection.responseCode != 200) throw IOException("HTTP ${connection.responseCode}")
        connection.inputStream.use { it.copyTo(target) }
    } finally {
        connection.disconnect()
    }
}

/** The file name an answer gives itself, without any folder; null when it names none. */
fun fileNameOf(disposition: String?): String? {
    val text = disposition.orEmpty()
    val name = Regex("filename\\*=UTF-8''([^;\\s]+)", RegexOption.IGNORE_CASE).find(text)?.let { URLDecoder.decode(it.groupValues[1].replace("+", "%2B"), "UTF-8") }
        ?: Regex("filename=\"([^\"]+)\"", RegexOption.IGNORE_CASE).find(text)?.groupValues?.get(1)
    return name?.replace(Regex("[/\\\\\\p{Cntrl}]"), "_")?.trimStart('.')?.ifBlank { null }
}
