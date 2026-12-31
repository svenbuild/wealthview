package app.wealthview.widget

import android.content.Context
import android.webkit.CookieManager
import app.wealthview.server.ServerAddress

/** With https its name starts with "__Host-". */
private const val SESSION_COOKIE = "wv_session="

/** What the widget knows, kept in the app's private storage: the last numbers and whether amounts are hidden. */
class WidgetStore(private val context: Context) {
    companion object {
        private var signOuts = 0
    }

    private val saved = context.getSharedPreferences("widget", Context.MODE_PRIVATE)

    /** The same server the app opens; null before one was chosen. */
    val serverUrl: String? by lazy { ServerAddress.of(context) }

    /** The last numbers; null before the first answer and while signed out. */
    var numbers: WidgetNumbers?
        get() = saved.getString("numbers", null)?.let { runCatching { WidgetNumbers.fromJson(it) }.getOrNull() }
        set(value) = saved.edit().putString("numbers", value?.toJson()).apply()

    /** How often the numbers were forgotten: an answer asked for before the last time is not kept (see `keep`). */
    val signOutsSoFar: Int get() = synchronized(Companion) { signOuts }

    /** Signed out: the numbers go, also those still on their way. */
    fun forget() = synchronized(Companion) {
        signOuts++
        numbers = null
    }

    /** Keeps the numbers asked for when there had been `since` sign outs. */
    fun keep(new: WidgetNumbers?, since: Int) = unlessSignedOut(since) { numbers = new }

    /** Does it unless there was a sign out after the first `since` ones; one that comes meanwhile waits. */
    fun unlessSignedOut(since: Int, then: () -> Unit) = synchronized(Companion) { if (signOuts == since) then() }

    /** Privacy mode of the app (the eye): the widget follows it. */
    var hidden: Boolean
        get() = saved.getBoolean("hidden", false)
        set(value) = saved.edit().putBoolean("hidden", value).apply()

    /** The last try did not reach the server. */
    var offline: Boolean
        get() = saved.getBoolean("offline", false)
        set(value) = saved.edit().putBoolean("offline", value).apply()

    /** The app's login (the cookies of its web view), or null when it is signed out. */
    fun login(): String? = serverUrl?.let { CookieManager.getInstance().getCookie(it) }?.takeIf { it.contains(SESSION_COOKIE) }
}
