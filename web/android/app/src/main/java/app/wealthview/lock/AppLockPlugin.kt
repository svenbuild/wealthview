package app.wealthview.lock

import app.wealthview.MainActivity
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

private const val LONGEST = 86_400

/** The lock in Settings (JavaScript side: web/src/update/appLock.ts). */
@CapacitorPlugin(name = "AppLock")
class AppLockPlugin : Plugin() {
    private val lock get() = (activity as MainActivity).lock

    /** state(): { seconds?, possible }: no seconds: off; possible: the phone has a screen lock to ask for. */
    @PluginMethod
    fun state(call: PluginCall) {
        val lock = lock ?: return call.reject("Not ready")
        call.resolve(JSObject().put("seconds", lock.seconds).put("possible", lock.possible))
    }

    /** set({ seconds? }): { changed }, after the phone confirmed who is there. No seconds: off. */
    @PluginMethod
    fun set(call: PluginCall) {
        val seconds = call.getInt("seconds")
        if (call.data.has("seconds") && (seconds == null || seconds !in 0..LONGEST)) return call.reject("seconds must be a number up to $LONGEST")
        activity.runOnUiThread {
            val lock = lock ?: return@runOnUiThread call.reject("Not ready")
            lock.change(seconds) { call.resolve(JSObject().put("changed", it)) }
        }
    }
}
