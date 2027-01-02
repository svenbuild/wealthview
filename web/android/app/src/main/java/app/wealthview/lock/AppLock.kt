package app.wealthview.lock

import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import app.wealthview.MainActivity
import app.wealthview.R
import app.wealthview.messages.PlanNotifications
import app.wealthview.widget.NetWorthWidget
import app.wealthview.widget.WidgetStore

private val state = LockState()
private const val SECONDS = "seconds"
private const val LOGIN = "/login"
/** The same as the lock of the phone itself: fingerprint, face, or its PIN. */
private const val WAYS = BIOMETRIC_WEAK or DEVICE_CREDENTIAL

/**
 * The lock of the app (DESIGN.md 2.12): a page over the web view until the phone confirmed who is there. The web view stays
 * as it was, so what was open is there again.
 */
class AppLock(private val activity: MainActivity) {
    private val saved = activity.getSharedPreferences("lock", Context.MODE_PRIVATE)
    private val cover: View = activity.layoutInflater.inflate(R.layout.lock, null)
    private val webView: View = activity.bridge.webView

    /** Android's question is open. */
    private var asking = false
    private var askOnResume = false

    /** Logging in with the password instead: covered until the login page is there. */
    private var signingOut = false

    /** How long the app may be away; 0: it always asks; null: the lock is off. */
    val seconds: Int? get() = saved.getInt(SECONDS, -1).takeIf { it >= 0 }

    val possible: Boolean get() = BiometricManager.from(activity).canAuthenticate(WAYS) == BiometricManager.BIOMETRIC_SUCCESS

    private val stay = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            activity.moveTaskToBack(true)
        }
    }

    init {
        activity.addContentView(cover, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        cover.findViewById<View>(R.id.lock_open).setOnClickListener { askToOpen() }
        cover.findViewById<View>(R.id.lock_password).setOnClickListener { signOut() }
        activity.onBackPressedDispatcher.addCallback(activity, stay)
        hideFromRecents()
        draw()
    }

    fun onStart() {
        // Android's own page for the PIN was in front: its answer follows.
        if (asking) return
        state.back(SystemClock.elapsedRealtime(), seconds)
        askOnResume = state.locked && !signingOut
        draw()
    }

    fun onResume() {
        if (askOnResume) askToOpen()
        askOnResume = false
    }

    fun onStop() = state.left(SystemClock.elapsedRealtime())

    /** A page is on the screen of the web view. */
    fun onPage(page: Uri) {
        // A page that was still loading comes first: the old numbers. Also uncovered: "No connection", a page of the app.
        val ours = "${page.scheme}://${page.authority}" == activity.bridge.serverUrl
        if (!signingOut || (ours && page.path != LOGIN)) return
        // An answer to the page before may have brought the login back.
        forgetLogin {
            signingOut = false
            state.open()
            draw()
        }
    }

    private fun forgetLogin(then: () -> Unit) = CookieManager.getInstance().removeAllCookies {
        CookieManager.getInstance().flush()
        then()
    }

    /** Changes the lock, once the phone confirmed who is there. */
    fun change(seconds: Int?, done: (Boolean) -> Unit) = ask(R.string.lock_change) { confirmed ->
        if (confirmed) {
            saved.edit().putInt(SECONDS, seconds ?: -1).apply()
            hideFromRecents()
        }
        done(confirmed)
    }

    private fun askToOpen() = ask(R.string.lock_title) { }

    private fun ask(title: Int, done: (Boolean) -> Unit) {
        if (asking) return done(false)
        if (!possible) {
            cover.findViewById<TextView>(R.id.lock_note).setText(R.string.lock_impossible)
            return done(false)
        }
        asking = true
        val answer = object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                asking = false
                state.open()
                draw()
                done(true)
            }

            override fun onAuthenticationError(code: Int, text: CharSequence) {
                asking = false
                // The app may have been left while the question was open.
                state.back(SystemClock.elapsedRealtime(), seconds)
                draw()
                done(false)
            }
        }
        BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), answer)
            .authenticate(BiometricPrompt.PromptInfo.Builder().setTitle(activity.getString(title)).setAllowedAuthenticators(WAYS).setConfirmationRequired(false).build())
    }

    /** The phone has nothing to ask for anymore, or its owner prefers the password: the login goes, and with it every number. */
    private fun signOut() {
        if (signingOut) return
        signingOut = true
        // Without a screen lock nobody could open or change it: off, until it is picked again.
        if (!possible) {
            saved.edit().remove(SECONDS).apply()
            hideFromRecents()
        }
        activity.bridge.webView.stopLoading()
        forgetLogin {
            WidgetStore(activity).forget()
            PlanNotifications.clear(activity)
            NetWorthWidget.draw(activity)
            activity.bridge.webView.loadUrl(activity.bridge.serverUrl + LOGIN)
        }
    }

    private fun draw() {
        cover.visibility = if (state.locked) View.VISIBLE else View.GONE
        webView.visibility = if (state.locked) View.INVISIBLE else View.VISIBLE
        stay.isEnabled = state.locked
        cover.findViewById<TextView>(R.id.lock_note).text = null
    }

    /** No picture of the numbers in the list of open apps. Before Android 13 this also forbids screenshots. */
    private fun hideFromRecents() {
        val on = seconds != null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) activity.setRecentsScreenshotEnabled(!on)
        else if (on) activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
}
