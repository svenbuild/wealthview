package app.wealthview.update

import app.wealthview.FakeConnection
import java.io.File
import java.nio.file.Files
import java.security.MessageDigest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class ApkDownloadTest {
    private val server = "https://wealthview.example.net"
    private val apk = "fake apk bytes".toByteArray()
    private val apkSha256 = MessageDigest.getInstance("SHA-256").digest(apk).joinToString("") { "%02x".format(it) }

    private fun expectError(code: String, block: () -> Unit) {
        try {
            block()
            fail("expected UpdateException $code")
        } catch (error: UpdateException) {
            assertEquals(code, error.code)
        }
    }

    private fun tempTarget(): File = File(Files.createTempDirectory("apk-test").toFile(), "updates/wealthview-10001.apk")

    @Test
    fun downloadUrlUsesTheServerOfTheAppAndTheVersionCode() {
        assertEquals("https://wealthview.example.net/api/app/android/apk/10001", downloadUrl(server, 10001).toString())
        assertEquals("http://192.168.1.10:8080/api/app/android/apk/7", downloadUrl("http://192.168.1.10:8080", 7).toString())
    }

    @Test
    fun downloadUrlRejectsAnythingButABareAddress() {
        for (bad in listOf(null, "https://wealthview.example.net/evil", "https://a@wealthview.example.net",
            "https://wealthview.example.net/?x=1", "https://wealthview.example.net/#x", "file:///sdcard/x.apk", "not a url")) {
            expectError("no_server") { downloadUrl(bad, 1) }
        }
        expectError("invalid_version_code") { downloadUrl(server, 0) }
    }

    @Test
    fun onlyAnIntegerVersionCodeFromJavaScriptIsAccepted() {
        assertEquals(10001, requestedVersionCode(10001))
        for (bad in listOf(null, "10001", "10001/../../x", 10001.5, 10001L, 0, -1, 2_100_000_001, true)) {
            expectError("invalid_version_code") { requestedVersionCode(bad) }
        }
    }

    @Test
    fun aDownloadRequestTakesItsUrlOnlyFromTheApp() {
        val request = DownloadRequest.of(10001, apkSha256, apk.size, server)
        assertEquals("$server/api/app/android/apk/10001", request.url.toString())
        assertEquals(apk.size.toLong(), request.size)
        assertNull(DownloadRequest.of(10001, apkSha256, null, server).size)
        expectError("invalid_sha256") { DownloadRequest.of(10001, apkSha256.uppercase(), null, server) }
        expectError("invalid_sha256") { DownloadRequest.of(10001, null, null, server) }
        expectError("invalid_version_code") { DownloadRequest.of("https://evil.example/x.apk", apkSha256, null, server) }
    }

    @Test
    fun downloadsWithTheCookieAndKeepsAVerifiedFile() {
        var connection: FakeConnection? = null
        val target = tempTarget()
        val progress = mutableListOf<Long>()
        ApkDownload { url -> FakeConnection(url, 200, apk).also { connection = it } }
            .run(downloadUrl(server, 10001), "wv_session=abc", apkSha256, apk.size.toLong(), target) { done, total ->
                progress += done
                assertEquals(apk.size.toLong(), total)
            }
        assertTrue(target.readBytes().contentEquals(apk))
        assertEquals(apkSha256, sha256Of(target))
        assertEquals("wv_session=abc", connection!!.getRequestProperty("Cookie"))
        assertFalse(connection!!.instanceFollowRedirects)
        assertTrue(connection!!.disconnected)
        assertEquals(apk.size.toLong(), progress.last())
        assertFalse(File(target.parentFile, "${target.name}.part").exists())
    }

    @Test
    fun aRedirectIsRejectedAndNothingIsSaved() {
        val target = tempTarget()
        for (status in listOf(301, 302, 303, 307, 308)) {
            expectError("redirect") { ApkDownload { url -> FakeConnection(url, status, apk) }.run(downloadUrl(server, 1), null, apkSha256, null, target) { _, _ -> } }
        }
        assertFalse(target.exists())
    }

    @Test
    fun anHttpErrorAbortsTheDownload() {
        val target = tempTarget()
        expectError("http_401") { ApkDownload { url -> FakeConnection(url, 401, ByteArray(0)) }.run(downloadUrl(server, 1), null, apkSha256, null, target) { _, _ -> } }
        assertFalse(target.exists())
    }

    @Test
    fun aChecksumMismatchAbortsAndDeletesTheFile() {
        val target = tempTarget()
        target.parentFile!!.mkdirs()
        target.writeText("older download")
        val otherSha256 = "0".repeat(64)
        expectError("checksum") { ApkDownload { url -> FakeConnection(url, 200, apk) }.run(downloadUrl(server, 1), null, otherSha256, null, target) { _, _ -> } }
        assertEquals("older download", target.readText())
        assertFalse(File(target.parentFile, "${target.name}.part").exists())
    }

    @Test
    fun stopsWhenMoreComesThanWasPublished() {
        val target = tempTarget()
        expectError("checksum") { ApkDownload { url -> FakeConnection(url, 200, apk) }.run(downloadUrl(server, 1), null, apkSha256, apk.size - 1L, target) { _, _ -> } }
        assertFalse(target.exists())
        assertFalse(File(target.parentFile, "${target.name}.part").exists())
    }
}
