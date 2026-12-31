package app.wealthview.server

import app.wealthview.FakeConnection
import java.io.IOException
import java.net.ConnectException
import java.net.InetAddress
import java.net.SocketTimeoutException
import java.net.URL
import java.net.UnknownHostException
import java.security.cert.CertPathValidatorException
import java.security.cert.CertificateException
import java.security.cert.CertificateExpiredException
import javax.net.ssl.SSLException
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.SSLPeerUnverifiedException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class ServerCheckTest {
    private val address = "https://wealth.example.org"
    private val health = """{"version":"1.2.3","demo":false,"setupRequired":false}"""

    private fun ip(text: String) = InetAddress.getByName(text)

    private fun answer(status: Int, body: String = "", headers: Map<String, String> = emptyMap()) =
        checkServer(address) { url: URL -> FakeConnection(url, status, body.toByteArray(), headers) }

    private fun checkServer(address: String, open: (URL) -> FakeConnection) = checkServer(address, { listOf(ip("192.168.1.10")) }, open)

    private fun failure(error: IOException) = checkServer(address) { FakeConnection(it, 0, failure = error) }.problem

    @Test
    fun findsWealthView() {
        assertNull(answer(200, health).problem)
        assertNull(answer(200, """{"version":"2.0.0-beta.1","demo":true,"more":{}}""").problem)
        checkServer("http://192.168.1.10:8080") {
            assertEquals("http://192.168.1.10:8080/api/health", it.toString())
            FakeConnection(it, 200, health).also { connection -> assertNull(connection.getRequestProperty("Cookie")) }
        }
    }

    @Test
    fun anythingElseIsNotWealthView() {
        for (body in listOf("", "<!doctype html>", "[]", "{}", """{"version":"1.2.3"}""", """{"status":"ok","demo":false}""", """{"version":7,"demo":false}""", "x".repeat(1_000_000))) {
            assertEquals(body.take(20), "other", answer(200, body).problem)
        }
        assertEquals("other", answer(404).problem)
        assertEquals("other", answer(400).problem)
        assertEquals("down", answer(502).problem)
        assertEquals("login", answer(401).problem)
        assertEquals("server_old", answer(200, """{"version":"0.9.9","demo":false}""").problem)
    }

    @Test
    fun neverFollowsButSaysWhereItMovedTo() {
        val moved = answer(301, headers = mapOf("Location" to "https://www.example.org/api/health"))
        assertEquals("moved", moved.problem)
        assertEquals("https://www.example.org", moved.to)
        // The login of a proxy, also one that carries the question along.
        for (location in listOf("https://login.example.org/?rd=https://wealth.example.org/api/health", "/login", "https://wealth.example.org/api/health", "javascript:alert(1)")) {
            assertNull(location, answer(302, headers = mapOf("Location" to location)).to)
        }
        assertEquals("login", answer(302, headers = mapOf("Location" to "https://login.example.org/")).problem)
    }

    @Test
    fun saysWhatIsWrongWithTheConnection() {
        assertEquals("unknown_name", failure(UnknownHostException()))
        assertEquals("unreachable", failure(ConnectException()))
        assertEquals("unreachable", failure(SocketTimeoutException()))
        assertEquals("no_https", failure(SSLHandshakeException("WRONG_VERSION_NUMBER")))
        assertEquals("no_https", failure(SSLException("Unable to parse TLS packet header")))
        assertEquals("certificate_name", failure(SSLPeerUnverifiedException("Hostname not verified")))
        // As Android wraps them.
        fun handshake(cause: Exception) = SSLHandshakeException("failed").apply { initCause(CertificateException(CertPathValidatorException("no", cause))) }
        assertEquals("certificate", failure(handshake(Exception("Trust anchor not found"))))
        assertEquals("certificate_date", failure(handshake(CertificateExpiredException())))
    }

    @Test
    fun withoutHttpsOnlyAtHome() {
        val asked = mutableListOf<URL>()
        fun problem(address: String, vararg found: String) = checkServer(address, { found.map(::ip) }) { asked += it; FakeConnection(it, 200, health) }.problem
        assertEquals("public", problem("http://wealth.example.org", "203.0.113.5"))
        assertEquals("public", problem("http://nas.lan", "192.168.1.10", "203.0.113.5"))
        // The server would not let anybody in there without https.
        assertEquals("public", problem("http://wealth.example.org", "192.168.1.10"))
        assertEquals("public", problem("http://wealth.example.org", "2001:db8::1"))
        assertTrue(asked.isEmpty())
        for (name in listOf("nas.lan:8080", "nas", "nas.fritz.box", "nas.tail1234.ts.net")) assertNull(name, problem("http://$name", "192.168.1.10"))
        assertNull(problem("http://[fd00::1]:8080", "fd00::1"))
        assertNull(problem("http://nas.lan:8080", "192.168.1.10", "fd12:3456::1"))
        assertEquals("unknown_name", checkServer("http://nas.lan", { throw UnknownHostException() }) { fail(); FakeConnection(it, 200) }.problem)
    }

    @Test
    fun knowsTheHomeNetwork() {
        for (home in listOf("10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.0.1", "169.254.1.1", "127.0.0.1", "100.64.0.1", "100.127.1.1", "::1", "fe80::1", "fd00::1", "fc00::1")) assertTrue(home, isAtHome(ip(home)))
        for (other in listOf("8.8.8.8", "172.32.0.1", "172.15.0.1", "192.169.0.1", "100.63.0.1", "100.128.0.1", "11.0.0.1", "2001:db8::1", "64:ff9b::1")) assertFalse(other, isAtHome(ip(other)))
    }

    @Test
    fun takesOnlyABareAddress() {
        for (good in listOf("https://wealth.example.org", "https://wealth.example.org:8443", "http://192.168.1.10:8080", "http://[fd00::1]:8080", "http://nas", "https://xn--mnchen-3ya.example")) assertTrue(good, isOrigin(good))
        for (bad in listOf(null, "", "wealth.example.org", "https://", "https://wealth.example.org/", "https://wealth.example.org/x", "https://a@wealth.example.org", "https://wealth.example.org?x", "https://wealth.example.org#x",
            "https://WEALTH.example.org", "https://wealth.example.org\\@evil.example", "ftp://nas", "file:///sdcard", "javascript:alert(1)", "https://a b", "https://nas:0", "https://nas\n", "https://nas:8080:9")) {
            assertFalse("$bad", isOrigin(bad))
            assertEquals("address", checkServer(bad.orEmpty()) { fail(); FakeConnection(it, 200) }.problem)
        }
    }

    @Test
    fun onlyTheSameSchemeHostAndPortBelongsToTheApp() {
        assertTrue(sameOrigin("https://nas.lan", "https", "nas.lan", -1))
        assertTrue(sameOrigin("https://nas.lan", "https", "nas.lan", 443))
        assertTrue(sameOrigin("http://nas.lan:8080", "http", "nas.lan", 8080))
        assertTrue(sameOrigin("http://[fd00::1]:8080", "http", "[fd00::1]", 8080))
        assertFalse(sameOrigin("https://nas.lan", "http", "nas.lan", -1))
        assertFalse(sameOrigin("https://nas.lan", "https", "nas.lan", 8443))
        assertFalse(sameOrigin("http://nas.lan:8080", "http", "nas.lan", -1))
        assertFalse(sameOrigin("https://nas.lan", "https", "evil.nas.lan", -1))
        assertFalse(sameOrigin("https://nas.lan", "https", null, -1))
    }
}
