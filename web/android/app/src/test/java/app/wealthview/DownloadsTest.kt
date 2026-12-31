package app.wealthview

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.URL
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class DownloadsTest {
    @Test
    fun takesTheNameOfTheAnswerAndNeverAFolder() {
        assertEquals("Steuern_2026.zip", fileNameOf("attachment; filename=\"Steuern_2026.zip\""))
        assertEquals("Ärztin_2026.jpg", fileNameOf("attachment; filename=\"Arztin_2026.jpg\"; filename*=UTF-8''%C3%84rztin_2026.jpg"))
        assertEquals("_.._x", fileNameOf("attachment; filename*=UTF-8''..%2F..%2Fx"))
        assertNull(fileNameOf("inline"))
        assertNull(fileNameOf(null))
    }

    @Test
    fun theAppFetchesTheFileItselfAndTheLoginGoesNowhereElse() {
        val url = URL("http://192.168.1.10:8080/api/tax/2026/pdf")
        val target = ByteArrayOutputStream()
        val connection = FakeConnection(url, 200, "a file")
        fetchFile(url, "wv_session=abc", target) { connection }
        assertEquals("a file", target.toString())
        assertEquals("wv_session=abc", connection.getRequestProperty("Cookie"))
        assertFalse(connection.instanceFollowRedirects)
        for (status in listOf(302, 401, 500)) {
            val none = ByteArrayOutputStream()
            assertThrows(IOException::class.java) { fetchFile(url, "wv_session=abc", none) { FakeConnection(url, status, "not the file") } }
            assertEquals(0, none.size())
        }
    }
}
