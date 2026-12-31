package app.wealthview

import com.getcapacitor.Plugin
import com.getcapacitor.annotation.CapacitorPlugin

// Capacitor gives every app plugins of its own that ask any address in the name of the page, read and write cookies, and
// serve files of the phone. WealthView uses none of them, and with them a page could go around the Content-Security-Policy
// and the HttpOnly login of the server. They cannot be left out, but a plugin registered later under the same name replaces
// them: these have no methods.

@CapacitorPlugin(name = "CapacitorHttp")
class NoHttp : Plugin()

@CapacitorPlugin(name = "CapacitorCookies")
class NoCookies : Plugin()

@CapacitorPlugin(name = "WebView")
class NoFiles : Plugin()
