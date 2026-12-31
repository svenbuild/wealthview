package app.wealthview.widget

import android.appwidget.AppWidgetManager
import app.wealthview.messages.PlanNotifications
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/** What the web app does with the widget (JavaScript side: web/src/update/homeWidget.ts). */
@CapacitorPlugin(name = "HomeWidget")
class HomeWidgetPlugin : Plugin() {
    /** state(): { placed, canAdd }: a widget is on the home screen; this launcher adds one when asked. */
    @PluginMethod
    fun state(call: PluginCall) {
        val canAdd = AppWidgetManager.getInstance(context).isRequestPinAppWidgetSupported
        call.resolve(JSObject().put("placed", NetWorthWidget.isPlaced(context)).put("canAdd", canAdd))
    }

    /** add(): Android asks the user where the widget goes. */
    @PluginMethod
    fun add(call: PluginCall) {
        AppWidgetManager.getInstance(context).requestPinAppWidget(NetWorthWidget.name(context), null, null)
        call.resolve()
    }

    /** hideAmounts({ hidden }): the app's privacy mode, at its start and when it changes. */
    @PluginMethod
    fun hideAmounts(call: PluginCall) {
        val hidden = call.getBoolean("hidden") ?: return call.reject("hidden must be true or false")
        WidgetStore(context).hidden = hidden
        NetWorthWidget.draw(context)
        call.resolve()
    }

    /** clear(): signed out, here or from elsewhere; the numbers go at once, also those in messages. */
    @PluginMethod
    fun clear(call: PluginCall) {
        WidgetStore(context).forget()
        PlanNotifications.clear(context)
        NetWorthWidget.draw(context)
        call.resolve()
    }
}
