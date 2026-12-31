package app.wealthview.messages

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import app.wealthview.MainActivity
import app.wealthview.R
import app.wealthview.askServer
import app.wealthview.remembered
import app.wealthview.widget.WidgetStore
import java.net.URL
import kotlin.concurrent.thread
import org.json.JSONObject

const val CHANNEL = "plan"
private const val MESSAGE = "message"
private const val HIDE_AMOUNTS = "hideAmounts"
private const val ANSWER = "answer"
private const val TYPED = "typed"

/** Messages of the page Plan as notifications (DESIGN.md 2.11). */
object PlanNotifications {
    private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java).apply {
        createNotificationChannel(NotificationChannel(CHANNEL, context.getString(R.string.messages_channel), NotificationManager.IMPORTANCE_DEFAULT))
    }

    /** Neither the app's notifications nor the channel are turned off. */
    fun allowed(context: Context): Boolean {
        val manager = manager(context)
        return manager.areNotificationsEnabled() && manager.getNotificationChannel(CHANNEL).importance != NotificationManager.IMPORTANCE_NONE
    }

    /** `notSaved`: the answer tapped in it did not reach the server. */
    fun show(context: Context, message: PlanMessage, hideAmounts: Boolean, notSaved: Boolean = false) {
        val masked = hideAmounts && lockScreenShowsAll(context)
        val text = if (notSaved) context.getString(R.string.messages_not_saved) else if (masked) null else message.text
        val open = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(MainActivity.PAGE, message.path)
        val notification = builder(context, if (masked) message.hiddenTitle else message.title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(PendingIntent.getActivity(context, message.id, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            .setAutoCancel(true)
            // Each one stays by itself: a tap on several that Android put together opens only the start page.
            .setGroup("${message.id}")
            .setVisibility(if (hideAmounts) NotificationCompat.VISIBILITY_PRIVATE else NotificationCompat.VISIBILITY_PUBLIC)
            .setPublicVersion(builder(context, message.hiddenTitle).build())
        message.answers.forEachIndexed { index, answer ->
            // The action keeps the buttons apart: Android does not compare extras.
            val tap = Intent("$ANSWER $index").setComponent(context.remembered("messages.AnswerReceiver"))
                .putExtra(MESSAGE, message.json.toString()).putExtra(HIDE_AMOUNTS, hideAmounts).putExtra(ANSWER, index)
            // Android writes the typed text into the intent: only then may it be changed (it names its receiver).
            val change = if (answer.input == null) PendingIntent.FLAG_IMMUTABLE else PendingIntent.FLAG_MUTABLE
            val send = PendingIntent.getBroadcast(context, message.id, tap, change or PendingIntent.FLAG_UPDATE_CURRENT)
            // On the lock screen the phone is unlocked first.
            val action = NotificationCompat.Action.Builder(0, answer.label, send).setAuthenticationRequired(true)
            if (answer.input != null) action.addRemoteInput(RemoteInput.Builder(TYPED).setLabel(answer.label).build())
            notification.addAction(action.build())
        }
        manager(context).notify(message.id, notification.build())
    }

    /**
     * The phone shows the whole message on its lock screen, whatever an app says about it (the usual setting of Android).
     * Amounts can then only be hidden everywhere. Not readable: taken as yes.
     */
    private fun lockScreenShowsAll(context: Context) =
        runCatching { Settings.Secure.getInt(context.contentResolver, "lock_screen_allow_private_notifications", 1) }.getOrDefault(1) != 0

    private fun builder(context: Context, title: String) =
        NotificationCompat.Builder(context, CHANNEL).setSmallIcon(R.drawable.ic_message).setColor(context.getColor(R.color.app_accent)).setContentTitle(title)

    fun remove(context: Context, message: PlanMessage) = manager(context).cancel(message.id)

    /** Signed out: no message stays. */
    fun clear(context: Context) = manager(context).cancelAll()
}

/** An answer tapped in a message goes to the server without opening the app. */
open class AnswerReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val message = PlanMessage(JSONObject(intent.getStringExtra(MESSAGE)!!))
        val answer = message.answers[intent.getIntExtra(ANSWER, 0)]
        val typed = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(TYPED)?.toString()
        val store = WidgetStore(context)
        val since = store.signOutsSoFar
        val pending = goAsync()
        thread {
            val saved = runCatching { store.login()?.let { askServer(URL(store.serverUrl + answer.path), it, answer.body(typed)) } }.getOrNull() != null
            store.unlessSignedOut(since) {
                if (saved) PlanNotifications.remove(context, message) else PlanNotifications.show(context, message, intent.getBooleanExtra(HIDE_AMOUNTS, true), notSaved = true)
            }
            pending.finish()
        }
    }
}
