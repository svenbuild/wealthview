package app.wealthview

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

/** Answers with a fixed status, body and headers, or fails; records what is sent. */
class FakeConnection(
    url: URL,
    private val status: Int,
    private val body: ByteArray = ByteArray(0),
    private val headers: Map<String, String> = emptyMap(),
    private val failure: IOException? = null,
) : HttpURLConnection(url) {
    constructor(url: URL, status: Int, body: String) : this(url, status, body.toByteArray())

    val sent = ByteArrayOutputStream()
    var disconnected = false

    override fun connect() = Unit
    override fun disconnect() { disconnected = true }
    override fun usingProxy() = false
    override fun getResponseCode() = if (failure == null) status else throw failure
    override fun getHeaderField(name: String): String? = headers[name]
    override fun getContentLengthLong() = body.size.toLong()
    override fun getInputStream(): InputStream = ByteArrayInputStream(body)
    override fun getOutputStream() = sent
}
