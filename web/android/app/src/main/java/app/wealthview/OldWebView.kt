package app.wealthview

import android.app.Activity
import android.view.Gravity
import android.widget.TextView
import androidx.webkit.WebViewFeature

/**
 * True: this web view is too old, and the screen says so instead of the app. Without document-start scripts Capacitor would
 * fetch the pages of the server itself and drop their CSP and other security headers; without message listeners it would give
 * its bridge to every page and not only to the server.
 */
fun Activity.tellsOldWebView(): Boolean {
    if (listOf(WebViewFeature.DOCUMENT_START_SCRIPT, WebViewFeature.WEB_MESSAGE_LISTENER).all(WebViewFeature::isFeatureSupported)) return false
    setContentView(
        TextView(this).apply {
            setText(R.string.webview_too_old)
            gravity = Gravity.CENTER
            setPadding(64, 64, 64, 64)
            textSize = 16f
            setLineSpacing(0f, 1.3f)
            setTextColor(getColor(R.color.app_text))
            setBackgroundColor(getColor(R.color.app_background))
        },
    )
    return true
}
