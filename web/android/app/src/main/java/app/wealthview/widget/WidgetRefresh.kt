package app.wealthview.widget

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.Context
import android.os.Build
import app.wealthview.askServer
import app.wealthview.remembered
import java.net.URL
import java.util.concurrent.Executors

private const val JOB_ID = 1

/**
 * Asks the server for the widget's numbers, once per run, as soon as there is a network. Runs every half hour
 * (res/xml/net_worth_widget.xml), when the app is left and when the widget's arrow is tapped.
 */
open class WidgetRefresh : JobService() {
    companion object {
        private val worker = Executors.newSingleThreadExecutor()

        /** `now`: the user waits for it. */
        fun start(context: Context, now: Boolean = false) {
            val job = JobInfo.Builder(JOB_ID, context.remembered("widget.WidgetRefresh")).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            val jobs = context.getSystemService(JobScheduler::class.java)
            // Android refuses an urgent job when the app had too many of them: then it is one like the others.
            if (now && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && jobs.schedule(job.setExpedited(true).build()) == JobScheduler.RESULT_SUCCESS) return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) job.setExpedited(false)
            jobs.schedule(job.build())
        }

        fun stop(context: Context) = context.getSystemService(JobScheduler::class.java).cancel(JOB_ID)
    }

    override fun onStartJob(params: JobParameters): Boolean {
        val store = WidgetStore(this)
        worker.execute {
            // Also anything the web view's cookie store throws (its package is being updated): a later run tries again.
            val failed = runCatching { refresh(store) }.isFailure
            store.offline = failed
            NetWorthWidget.draw(this)
            jobFinished(params, failed)
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean = true

    private fun refresh(store: WidgetStore) {
        val since = store.signOutsSoFar
        val login = store.login()
        val numbers = login?.let { askServer(URL("${store.serverUrl}/api/overview?range=1M"), it) }?.let(WidgetNumbers::fromOverview)
        // Signed out in the app, or the last widget removed, while the answer was on its way: nothing is kept.
        store.keep(if (store.login() == null || !NetWorthWidget.isPlaced(this)) null else numbers, since)
    }
}
