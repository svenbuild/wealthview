package app.wealthview.messages

import android.Manifest
import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback

private const val ALIAS = "messages"

/** What the web app does with the messages (JavaScript side: web/src/update/messages.ts). */
@CapacitorPlugin(name = "Messages", permissions = [Permission(alias = ALIAS, strings = [Manifest.permission.POST_NOTIFICATIONS])])
class MessagesPlugin : Plugin() {
    /** state(): { allowed }: the phone shows messages of this app. */
    @PluginMethod
    fun state(call: PluginCall) = answer(call)

    /** allow(): { allowed }: Android asks the user, or opens its notification settings when it does not ask (anymore). */
    @PluginMethod
    fun allow(call: PluginCall) {
        if (PlanNotifications.allowed(context)) return answer(call)
        val state = getPermissionState(ALIAS)
        val asks = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && state != PermissionState.GRANTED && state != PermissionState.DENIED
        if (!asks) return openSettings(call)
        call.data.put("askedBefore", state == PermissionState.PROMPT_WITH_RATIONALE)
        requestPermissionForAlias(ALIAS, call, "asked")
    }

    @PermissionCallback
    private fun asked(call: PluginCall) {
        // A first no can be asked again. Refused for good without one: Android did not ask at all, because the user had
        // turned the notifications off in its settings.
        if (getPermissionState(ALIAS) == PermissionState.DENIED && call.getBoolean("askedBefore") == false) openSettings(call) else answer(call)
    }

    private fun openSettings(call: PluginCall) =
        startActivityForResult(call, Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName), "settingsClosed")

    @ActivityCallback
    private fun settingsClosed(call: PluginCall?, @Suppress("UNUSED_PARAMETER") result: ActivityResult) {
        if (call != null) answer(call)
    }

    private fun answer(call: PluginCall) {
        MessagesJob.start(context)
        call.resolve(JSObject().put("allowed", PlanNotifications.allowed(context)))
    }

    /** refresh(): asks the server now. */
    @PluginMethod
    fun refresh(call: PluginCall) = MessagesJob.ask(context) { call.resolve() }
}
