package app.wealthview.server

import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.drawable.Icon
import android.webkit.CookieManager
import android.webkit.WebStorage
import app.wealthview.R
import app.wealthview.messages.MessagesJob
import app.wealthview.messages.PlanNotifications
import app.wealthview.widget.NetWorthWidget
import app.wealthview.widget.WidgetStore
import com.getcapacitor.CapConfig
import java.net.URI
import org.json.JSONObject

private const val ADDRESS = "address"

/**
 * The one server this app belongs to: built in (WV_SERVER_URL, an app made for one server) or chosen on the first start.
 * Only SetupActivity changes it, after a check and by the hand of the user; no page of a server can.
 */
object ServerAddress {
    private fun saved(context: Context) = context.getSharedPreferences("server", Context.MODE_PRIVATE)

    /** The built in address, which cannot be changed. */
    fun fixed(context: Context): String? = CapConfig.loadDefault(context).serverUrl

    fun of(context: Context): String? = fixed(context) ?: saved(context).getString(ADDRESS, null)

    /** A later update without a built in address goes on with this one, and does not ask. */
    fun keepFixed(context: Context) {
        fixed(context)?.let { saved(context).edit().putString(ADDRESS, it).apply() }
    }

    /** Another server: login, numbers, messages and pages of the one before go. */
    fun change(context: Context, address: String) {
        if (address == of(context)) return
        val store = WidgetStore(context)
        store.forget()
        store.hidden = false
        PlanNotifications.clear(context)
        MessagesJob.forget(context)
        CookieManager.getInstance().removeAllCookies(null)
        WebStorage.getInstance().deleteAllData()
        saved(context).edit().putString(ADDRESS, address).commit()
        NetWorthWidget.draw(context)
    }

    /** "Change server" when the icon of the app is held: also when the server is gone or does not know this app. */
    fun offerChange(context: Context) {
        if (fixed(context) != null) return
        val shortcut = ShortcutInfo.Builder(context, "server")
            .setShortLabel(context.getString(R.string.change_server))
            .setIcon(Icon.createWithResource(context, R.mipmap.ic_launcher))
            .setIntent(Intent(Intent.ACTION_VIEW).setClass(context, SetupActivity::class.java))
        context.getSystemService(ShortcutManager::class.java).dynamicShortcuts = listOf(shortcut.build())
    }
}

/** The config of the build with the chosen server; without one, the page that asks for it (shell-web/index.html). */
fun shellConfig(context: Context, address: String?): CapConfig {
    val config = JSONObject(context.assets.open("capacitor.config.json").use { it.readBytes().decodeToString() })
    val server = config.getJSONObject("server")
    if (address == null) server.put("appStartPath", "/index.html?setup")
    else server.put("url", address).put("errorPath", "index.html?${URI(address).authority}")
    val debuggable = context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
    config.put("android", (config.optJSONObject("android") ?: JSONObject()).put("webContentsDebuggingEnabled", debuggable))
    @Suppress("DEPRECATION")
    return CapConfig(context.assets, config)
}
