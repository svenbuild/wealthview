package app.wealthview

import java.io.IOException
import java.net.URL
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class ServerTest {
    private val url = URL("https://wealth.example/api/plan")

    @Test
    fun asksWithTheLoginAndTellsSignedOutFromBroken() {
        val good = FakeConnection(url, 200, "{}")
        assertEquals("{}", askServer(url, "a=b") { good })
        assertEquals("GET", good.requestMethod)
        assertEquals("a=b", good.getRequestProperty("Cookie"))
        assertEquals("1", good.getRequestProperty("X-WealthView-Widget"))
        assertNull(askServer(url, "a=b") { FakeConnection(url, 401, "") })
        // A redirect or an error page is no answer, and does not mean signed out.
        assertThrows(IOException::class.java) { askServer(url, "a=b") { FakeConnection(url, 302, "") } }
        assertThrows(IOException::class.java) { askServer(url, "a=b") { FakeConnection(url, 503, "") } }
    }

    @Test
    fun sendsJson() {
        val connection = FakeConnection(url, 200, "{}")
        askServer(url, "a=b", """{"to":"taxes"}""") { connection }
        assertEquals("PUT", connection.requestMethod)
        assertEquals("application/json", connection.getRequestProperty("Content-Type"))
        assertEquals("""{"to":"taxes"}""", connection.sent.toString())
    }

    @Test
    fun opensOnlyPagesOfOurServer() {
        val server = "https://wealth.example"
        assertEquals("https://wealth.example/plan?month=1", pageUrl(server, "/plan?month=1"))
        for (path in listOf(null, "", "plan", "//other.example", "/\\other.example", ".other.example/", "@other.example/", "https://other.example/", "javascript:alert(1)")) {
            assertNull(path, pageUrl(server, path))
        }
        assertNull(pageUrl(null, "/plan"))
        assertEquals("https://wealth.example/", pageUrl(server, "/"))
        assertEquals("https://wealth.example/transactions?category=a%2Fb&entry=x.y", pageUrl(server, "/transactions?category=a%2Fb&entry=x.y"))
    }

    /** Another app may name the page: it gets no file of the server into the Downloads of the phone. */
    @Test
    fun opensNoAnswerOfTheServer() {
        for (path in listOf("/api", "/api/transactions/export.csv", "/API/boot", "/%61pi/boot", "/plan/../api/boot", "/./api/boot", "/plan//api", "/\tapi/boot", "/api?x", "/api#x")) {
            assertNull(path, pageUrl("https://wealth.example", path))
        }
    }
}
