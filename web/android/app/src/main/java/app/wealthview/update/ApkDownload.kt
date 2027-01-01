package app.wealthview.update

import app.wealthview.server.isOrigin
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

// Plain JVM part of the update (DESIGN.md 2.9), unit tested without Android: download URL, download, checksum.

class UpdateException(val code: String, message: String) : Exception(message)

private const val MAX_VERSION_CODE = 2_100_000_000

/** The versionCode argument from JavaScript: only a JSON integer is accepted (no text, no decimals). */
fun requestedVersionCode(value: Any?): Int {
    if (value !is Int || value < 1 || value > MAX_VERSION_CODE) {
        throw UpdateException("invalid_version_code", "versionCode must be a positive integer")
    }
    return value
}

fun isSha256(value: Any?): Boolean = value is String && Regex("^[0-9a-f]{64}$").matches(value)

/** A checked download({ versionCode, sha256, size }) call. `serverUrl` is the server of this app, never from JavaScript. */
class DownloadRequest(val versionCode: Int, val sha256: String, val size: Long?, val url: URL) {
    companion object {
        fun of(versionCode: Any?, sha256: Any?, size: Any?, serverUrl: String?): DownloadRequest {
            if (!isSha256(sha256)) throw UpdateException("invalid_sha256", "sha256 must be 64 lowercase hex characters")
            val code = requestedVersionCode(versionCode)
            // A web app older than this check sends no size.
            return DownloadRequest(code, sha256 as String, (size as? Number)?.toLong(), downloadUrl(serverUrl, code))
        }
    }
}

/** The only URL an update is downloaded from: the server of this app plus the integer versionCode. JavaScript never passes a URL. */
fun downloadUrl(serverUrl: String?, versionCode: Int): URL {
    if (!isOrigin(serverUrl)) throw UpdateException("no_server", "No server to download the update from")
    return URL("$serverUrl/api/app/android/apk/${requestedVersionCode(versionCode)}")
}

fun sha256Of(file: File): String = file.inputStream().use { input ->
    val digest = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(64 * 1024)
    while (true) {
        val read = input.read(buffer)
        if (read < 0) break
        digest.update(buffer, 0, read)
    }
    hex(digest.digest())
}

private fun hex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it) }

/**
 * Downloads `url` to `target`, following no redirects, and keeps the file only if its size (null: not known) and SHA-256 fit.
 * `open` is replaceable for tests.
 */
class ApkDownload(private val open: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection }) {
    fun run(url: URL, cookie: String?, sha256: String, size: Long?, target: File, onProgress: (downloaded: Long, total: Long) -> Unit) {
        if (!isSha256(sha256)) throw UpdateException("invalid_sha256", "sha256 must be 64 lowercase hex characters")
        val partial = File(target.parentFile, "${target.name}.part")
        val connection = open(url)
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 15_000
            connection.readTimeout = 30_000
            if (cookie != null) connection.setRequestProperty("Cookie", cookie)
            val status = connection.responseCode
            if (status in 300..399) throw UpdateException("redirect", "The server answered with a redirect; updates never follow one")
            if (status != 200) throw UpdateException("http_$status", "Download failed with HTTP $status")
            val total = connection.contentLengthLong
            val digest = MessageDigest.getInstance("SHA-256")
            target.parentFile?.mkdirs()
            connection.inputStream.use { input ->
                partial.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    var downloaded = 0L
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        output.write(buffer, 0, read)
                        digest.update(buffer, 0, read)
                        downloaded += read
                        if (size != null && downloaded > size) throw UpdateException("checksum", "The download is larger than the published update")
                        onProgress(downloaded, total)
                    }
                }
            }
            if (hex(digest.digest()) != sha256) throw UpdateException("checksum", "The download does not match the published checksum")
            target.delete()
            if (!partial.renameTo(target)) throw UpdateException("io", "Could not save the update")
        } finally {
            partial.delete()
            connection.disconnect()
        }
    }
}
