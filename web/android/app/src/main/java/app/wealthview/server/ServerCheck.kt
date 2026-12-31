package app.wealthview.server

import java.io.IOException
import java.net.HttpURLConnection
import java.net.Inet6Address
import java.net.InetAddress
import java.net.URI
import java.net.URL
import java.net.UnknownHostException
import java.security.cert.CertificateException
import java.security.cert.CertificateExpiredException
import java.security.cert.CertificateNotYetValidException
import javax.net.ssl.SSLException
import javax.net.ssl.SSLPeerUnverifiedException
import org.json.JSONObject

// Plain JVM part of choosing a server, unit tested without Android: which addresses are allowed, and what answers there.

/** Raise it only when the app needs something an older server does not have. */
const val OLDEST_SERVER = "1.0.0"

private const val MAX_ANSWER = 64 * 1024
private val ORIGIN = Regex("(https?)://(\\[[0-9a-f:.]+]|[a-z0-9_][a-z0-9._-]*)(:[1-9][0-9]{0,4})?")

/** An address the way the web view writes an origin: scheme, host in small letters, the port only when it is not the usual one. */
fun isOrigin(address: String?): Boolean = address != null && ORIGIN.matches(address)

/** Same scheme, host and port: the only pages that belong to the app. */
fun sameOrigin(server: String, scheme: String?, host: String?, port: Int): Boolean {
    val own = URI(server)
    fun usual(scheme: String?) = if (scheme == "https") 443 else 80
    return own.scheme == scheme && own.host == host && (if (own.port == -1) usual(own.scheme) else own.port) == (if (port == -1) usual(scheme) else port)
}

/** An address that only the own network (or a VPN of its own, like Tailscale) reaches: never one of the internet. */
fun isAtHome(address: InetAddress): Boolean {
    if (address.isLoopbackAddress || address.isSiteLocalAddress || address.isLinkLocalAddress) return true
    val bytes = address.address.map { it.toInt() and 0xff }
    return if (address is Inet6Address) bytes[0] and 0xfe == 0xfc else bytes[0] == 100 && bytes[1] in 64..127
}

/** Names that are never one of the internet: the server itself allows a login without https only there (shared/src/homeHost.ts). */
private val HOME_NAME = Regex("[^.]+|(.*\\.)?(localhost|local|lan|home|internal|intranet|localdomain|home\\.arpa|fritz\\.box|ts\\.net)")
private val IP = Regex("\\[.*]|\\d+(\\.\\d+){3}")

/** `problem`: a name from the list in shell-web/index.html, null when WealthView answers. `to`: where the server sends on to. */
class ServerAnswer(val problem: String?, val to: String? = null)

/** Asks an address whether WealthView is there. `resolve` and `open` are replaceable for tests. */
fun checkServer(
    address: String,
    resolve: (String) -> List<InetAddress> = { InetAddress.getAllByName(it).toList() },
    open: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection },
): ServerAnswer {
    if (!isOrigin(address)) return ServerAnswer("address")
    val url = URL("$address/api/health")
    val connection = try {
        // Without https anybody on the way can read along: only where that way is the own network.
        val mayBeOpen = { host: String -> (IP.matches(host) || HOME_NAME.matches(host)) && resolve(host).all(::isAtHome) }
        if (url.protocol == "http" && !mayBeOpen(url.host)) return ServerAnswer("public")
        open(url)
    } catch (_: UnknownHostException) {
        return ServerAnswer("unknown_name")
    }
    return try {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 6_000
        connection.readTimeout = 10_000
        connection.setRequestProperty("Accept", "application/json")
        when (connection.responseCode) {
            200 -> ServerAnswer(problemOf(connection.inputStream.use { it.readNBytesUpTo(MAX_ANSWER) }))
            in 300..399 -> sentOnTo(connection.getHeaderField("Location"), address)
            401, 403, 407 -> ServerAnswer("login")
            502, 503, 504 -> ServerAnswer("down")
            else -> ServerAnswer("other")
        }
    } catch (error: IOException) {
        ServerAnswer(problemOf(error))
    } finally {
        connection.disconnect()
    }
}

/** Not readNBytes: Android has it only since 13. */
private fun java.io.InputStream.readNBytesUpTo(max: Int): String {
    val bytes = ByteArray(max)
    var length = 0
    while (length < max) length += read(bytes, length, max - length).takeIf { it > 0 } ?: break
    return String(bytes, 0, length)
}

/** The answer of GET /api/health (shared/src/api.ts, HealthResponse). */
private fun problemOf(answer: String): String? {
    val health = runCatching { JSONObject(answer) }.getOrNull() ?: return "other"
    if (health.opt("demo") !is Boolean) return "other"
    val version = numbersOf(health.optString("version")) ?: return "other"
    val oldest = numbersOf(OLDEST_SERVER)!!
    val difference = version.zip(oldest).map { (has, needs) -> has.compareTo(needs) }.firstOrNull { it != 0 } ?: 0
    return if (difference < 0) "server_old" else null
}

private fun numbersOf(version: String): List<Int>? = Regex("(\\d{1,5})\\.(\\d{1,5})\\.(\\d{1,5})([-+].*)?").matchEntire(version)?.groupValues?.subList(1, 4)?.map(String::toInt)

/** A server that moved (http to https, a new name) sends the same question on; anything else is the login of a proxy. */
private fun sentOnTo(location: String?, address: String): ServerAnswer {
    val target = runCatching { URL(URL("$address/api/health"), location) }.getOrNull() ?: return ServerAnswer("other")
    val origin = "${target.protocol}://${target.authority}".lowercase()
    return if (target.path == "/api/health" && isOrigin(origin) && origin != address) ServerAnswer("moved", origin) else ServerAnswer("login")
}

private fun problemOf(error: IOException): String {
    val causes = generateSequence<Throwable>(error) { it.cause }.take(10).toList()
    return when {
        error is UnknownHostException -> "unknown_name"
        error is SSLPeerUnverifiedException -> "certificate_name"
        causes.any { it is CertificateExpiredException || it is CertificateNotYetValidException } -> "certificate_date"
        causes.any { it is CertificateException } -> "certificate"
        error is SSLException -> "no_https"
        else -> "unreachable"
    }
}
