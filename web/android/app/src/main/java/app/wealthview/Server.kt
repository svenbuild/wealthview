package app.wealthview

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/**
 * Asks the server while the app is closed (widget, messages): its answer, or null when it does not know the login anymore.
 * With `send` (JSON) it is a PUT. The header tells the server not to extend the login: only opening the app does that.
 * `open` is replaceable for tests.
 */
fun askServer(url: URL, login: String, send: String? = null, open: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection }): String? {
    val connection = open(url)
    try {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 15_000
        connection.readTimeout = 30_000
        connection.setRequestProperty("Cookie", login)
        connection.setRequestProperty("Accept", "application/json")
        connection.setRequestProperty("X-WealthView-Widget", "1")
        if (send != null) {
            connection.requestMethod = "PUT"
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            connection.outputStream.use { it.write(send.toByteArray()) }
        }
        val status = connection.responseCode
        if (status == 401) return null
        if (status != 200) throw IOException("HTTP $status")
        return connection.inputStream.use { it.readBytes().decodeToString() }
    } finally {
        connection.disconnect()
    }
}

/** A page, never an answer of the server: other apps can start this one with a path, and a file from /api would be downloaded and handed on. */
private val PAGE_PATH = Regex("/(?!api(/|$))([\\w-]+(/[\\w-]+)*)?/?", RegexOption.IGNORE_CASE)

/** Address of a page of the app, or null when `path` is not one of our own server. */
fun pageUrl(serverUrl: String?, path: String?): String? =
    if (serverUrl == null || path == null || !PAGE_PATH.matches(path.substringBefore('?').substringBefore('#'))) null else serverUrl + path
