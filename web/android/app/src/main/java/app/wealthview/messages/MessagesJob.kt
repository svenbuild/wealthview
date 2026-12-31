package app.wealthview.messages

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.Context
import app.wealthview.askServer
import app.wealthview.remembered
import app.wealthview.widget.WidgetStore
import java.net.URL
import java.util.concurrent.Executors

/** The widget's job is 1. */
private const val JOB_ID = 2
private const val EVERY = 30 * 60 * 1000L
/** Id of the last message shown. */
private const val LAST = "last"

/** Asks the server for new messages every half hour and shows them, as long as the user allows messages. */
open class MessagesJob : JobService() {
    companion object {
        /** One after the other: no message is asked for twice. */
        private val worker = Executors.newSingleThreadExecutor()

        private fun saved(context: Context) = context.getSharedPreferences("messages", Context.MODE_PRIVATE)

        /** Starts it when messages are allowed and it is not running yet, stops it when they are not allowed anymore. */
        fun start(context: Context) {
            val jobs = context.getSystemService(JobScheduler::class.java)
            if (!PlanNotifications.allowed(context)) {
                jobs.cancel(JOB_ID)
                // Allowed again one day: from then on, not everything since today.
                forget(context)
            } else if (jobs.getPendingJob(JOB_ID) == null) {
                val job = JobInfo.Builder(JOB_ID, context.remembered("messages.MessagesJob"))
                jobs.schedule(job.setPeriodic(EVERY).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true).build())
            }
        }

        /** Another server: from then on, its messages from now. */
        fun forget(context: Context) = saved(context).edit().remove(LAST).apply()

        /** Asks now. Without an answer (no network, the web view is being updated) the next run tries again. */
        fun ask(context: Context, done: () -> Unit) = worker.execute {
            runCatching { showNew(context) }
            done()
        }

        private fun showNew(context: Context) {
            val store = WidgetStore(context)
            val since = store.signOutsSoFar
            val login = store.login() ?: return
            val saved = saved(context)
            val last = if (saved.contains(LAST)) saved.getLong(LAST, 0) else null
            val new = PlanMessages.fromAnswer(askServer(URL(store.serverUrl + messagesPath(last)), login) ?: return)
            // Signed out while the answer was on its way: nothing is shown.
            if (store.login() == null) return
            store.unlessSignedOut(since) {
                for (message in new.messages) PlanNotifications.show(context, message, new.hideAmounts)
                saved.edit().putLong(LAST, new.last).apply()
            }
        }
    }

    override fun onStartJob(params: JobParameters): Boolean {
        start(this)
        if (!PlanNotifications.allowed(this)) return false
        ask(this) { jobFinished(params, false) }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean = false
}
