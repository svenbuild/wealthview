package app.wealthview

import android.content.Intent
import android.os.Bundle
import android.os.Environment
import android.webkit.CookieManager
import app.wealthview.lock.AppLock
import app.wealthview.lock.AppLockPlugin
import app.wealthview.messages.MessagesJob
import app.wealthview.messages.MessagesPlugin
import app.wealthview.server.ServerAddress
import app.wealthview.server.ServerPages
import app.wealthview.server.ServerPlugin
import app.wealthview.server.SetupActivity
import app.wealthview.server.shellConfig
import app.wealthview.update.ApkUpdaterPlugin
import app.wealthview.widget.HomeWidgetPlugin
import app.wealthview.widget.NetWorthWidget
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    companion object {
        /** Extra of the intent: the page to open, a path of our server. */
        const val PAGE = "page"
    }

    /** Null until a server was chosen. */
    var lock: AppLock? = null
        private set

    override fun onCreate(savedInstanceState: Bundle?) {
        // Local plugins are registered before the bridge starts.
        registerPlugin(ApkUpdaterPlugin::class.java)
        registerPlugin(HomeWidgetPlugin::class.java)
        registerPlugin(MessagesPlugin::class.java)
        registerPlugin(ServerPlugin::class.java)
        registerPlugin(AppLockPlugin::class.java)
        registerPlugins(listOf(NoHttp::class.java, NoCookies::class.java, NoFiles::class.java))
        // Android starts the app again with its last intent: the message was opened back then.
        if (savedInstanceState != null || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) intent.removeExtra(PAGE)
        // Photos taken for an upload are on the server by now.
        if (savedInstanceState == null) getExternalFilesDir(Environment.DIRECTORY_PICTURES)?.listFiles()?.forEach { it.delete() }
        super.onCreate(savedInstanceState)
    }

    override fun load() {
        if (tellsOldWebView()) return
        val server = ServerAddress.of(this)
        if (server == null) {
            // The icon tapped again while it asks: the same page with what was typed, not a second one over it.
            startActivity(Intent(this, SetupActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP))
            return finish()
        }
        ServerAddress.keepFixed(this)
        config = if (ServerAddress.fixed(this) == null) shellConfig(this, server) else null
        super.load()
        lock = AppLock(this)
        bridge.setWebViewClient(ServerPages(bridge) { lock?.onPage(it) })
        bridge.webView.setDownloadListener(Downloads(this, bridge.serverUrl))
    }

    /** A tapped message; also called with the intent the app was started with. */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        pageUrl(bridge?.serverUrl, intent.getStringExtra(PAGE))?.let { bridge.webView.loadUrl(it) }
    }

    override fun onStart() {
        super.onStart()
        MessagesJob.start(this)
        ServerAddress.offerChange(this)
        lock?.onStart()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) lock?.onFocus()
    }

    override fun onStop() {
        super.onStop()
        lock?.onStop()
    }

    override fun onPause() {
        super.onPause()
        // Write the session cookie to disk now, so the login survives the app being closed.
        CookieManager.getInstance().flush()
        // The home screen comes next: its widget shows what the app just showed (currency, login, new numbers).
        NetWorthWidget.update(this)
    }
}
