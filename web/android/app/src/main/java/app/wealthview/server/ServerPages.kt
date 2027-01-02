package app.wealthview.server

import android.content.Intent
import android.net.Uri
import android.net.http.SslError
import android.webkit.SslErrorHandler
import android.webkit.WebResourceRequest
import android.webkit.WebView
import com.getcapacitor.Bridge
import com.getcapacitor.BridgeWebViewClient

/** Only the pages of the chosen server open in the app; when none can, the page "No connection" says why. */
class ServerPages(private val bridge: Bridge, private val onShown: (Uri) -> Unit) : BridgeWebViewClient(bridge) {
    /** A page of the server is on the screen. */
    private var open = false

    private fun isOurs(url: Uri) = sameOrigin(bridge.serverUrl, url.scheme, url.host, url.port)

    /** Capacitor compares the host only: another port is another server and opens in the browser, like any other link. */
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val url = request.url
        if (url.scheme != "http" && url.scheme != "https" || isOurs(url)) return super.shouldOverrideUrlLoading(view, request)
        // The very first page leads elsewhere: a login in front of the server, which would leave the app empty.
        if (request.isRedirect && !open) bridge.errorUrl?.let(view::loadUrl)
        else runCatching { bridge.activity.startActivity(Intent(Intent.ACTION_VIEW, url)) }
        return true
    }

    override fun onPageCommitVisible(view: WebView, url: String) {
        super.onPageCommitVisible(view, url)
        open = isOurs(Uri.parse(url))
        onShown(Uri.parse(url))
    }

    /** A certificate the phone does not accept: without this the screen stays black. */
    override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
        handler.cancel()
        bridge.errorUrl?.let(view::loadUrl)
    }
}
