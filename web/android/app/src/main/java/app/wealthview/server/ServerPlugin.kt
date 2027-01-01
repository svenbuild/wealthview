package app.wealthview.server

import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.util.concurrent.Executors

private val worker = Executors.newSingleThreadExecutor()

/** `answer`: what the page gets, { address, problem?, to? }. */
fun check(context: Context, address: String, answer: (JSObject) -> Unit) = worker.execute {
    val online = context.getSystemService(ConnectivityManager::class.java).activeNetwork != null
    val found = if (online) checkServer(address) else ServerAnswer("offline")
    answer(JSObject().put("address", address).put("problem", found.problem).put("to", found.to))
}

/** What the pages of the server can do about it (JavaScript side: web/src/update/server.ts): only open the question. */
@CapacitorPlugin(name = "Server")
class ServerPlugin : Plugin() {
    /** state(): { address, canChange }. */
    @PluginMethod
    fun state(call: PluginCall) = call.resolve(JSObject().put("address", bridge.serverUrl).put("canChange", ServerAddress.fixed(context) == null))

    /** change(): asks the user for another address. */
    @PluginMethod
    fun change(call: PluginCall) {
        if (ServerAddress.fixed(context) != null) return call.reject("This app is built for one specific server")
        activity.startActivity(Intent(context, SetupActivity::class.java))
        call.resolve()
    }

    /** why(): { address, problem? }: what is wrong with the server, for the page "No connection". */
    @PluginMethod
    fun why(call: PluginCall) = check(context, bridge.serverUrl) { call.resolve(it) }
}
