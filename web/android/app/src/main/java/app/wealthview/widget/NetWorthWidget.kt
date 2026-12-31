package app.wealthview.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.net.ConnectivityManager
import android.os.Bundle
import android.text.SpannableString
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.view.View
import android.widget.RemoteViews
import app.wealthview.MainActivity
import app.wealthview.R
import app.wealthview.remembered
import java.time.Instant
import java.time.ZoneId

/** From this height on (dp) the widget has room for the month: its change and its line. */
private const val MONTH_FROM_HEIGHT = 156
/** Height of everything above the line, and the padding at the sides (res/layout/net_worth_widget.xml). */
private const val TEXT_HEIGHT = 124
private const val SIDE_PADDING = 32

/**
 * The net worth on the home screen (DESIGN.md 2.10): value, today's change and, when it is tall enough, the last month as a
 * line. A tap opens the app, the arrow asks for new numbers.
 */
open class NetWorthWidget : AppWidgetProvider() {
    companion object {
        private const val REFRESH = "app.wealthview.widget.REFRESH"

        fun name(context: Context): ComponentName = context.remembered("widget.NetWorthWidget")

        private fun ids(context: Context) = AppWidgetManager.getInstance(context).getAppWidgetIds(name(context))

        fun isPlaced(context: Context): Boolean = ids(context).isNotEmpty()

        /** Draws every placed widget from what is stored. */
        fun draw(context: Context, busy: Boolean = false) {
            val manager = AppWidgetManager.getInstance(context)
            for (id in ids(context)) manager.updateAppWidget(id, views(context, manager.getAppWidgetOptions(id), busy))
        }

        /** The app was left or its eye was tapped: show what is known now, then ask the server. */
        fun update(context: Context) {
            if (!isPlaced(context)) return
            val store = WidgetStore(context)
            // Signed out: the numbers go at once, also without a network. When Android is just replacing the web view, its
            // cookies cannot be read: nothing is known about the login then.
            val login = runCatching { store.login() }
            if (login.isSuccess && login.getOrNull() == null) store.numbers = null
            // Without a network the job below waits for one: the widget says so meanwhile.
            if (!isOnline(context)) store.offline = true
            draw(context)
            WidgetRefresh.start(context)
        }

        private fun isOnline(context: Context) = context.getSystemService(ConnectivityManager::class.java).activeNetwork != null

        private fun views(context: Context, size: Bundle, busy: Boolean): RemoteViews {
            val store = WidgetStore(context)
            val numbers = store.numbers
            val views = RemoteViews(context.packageName, if (numbers == null) R.layout.net_worth_widget_empty else R.layout.net_worth_widget)
            val open = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            views.setOnClickPendingIntent(android.R.id.background, PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE))
            if (numbers == null) return views

            val hidden = store.hidden
            val now = Instant.now()
            val zone = ZoneId.systemDefault()
            val age = ageOf(numbers.asOf, now, zone)
            views.setTextViewText(R.id.age, if (store.offline) context.getString(R.string.widget_offline, age) else age)
            views.setTextViewText(R.id.worth, worth(context, numbers, hidden))
            val todayLabel = if (isToday(numbers.asOf, now, zone)) context.getString(R.string.widget_today) else age
            views.setTextViewText(R.id.today, line(context, todayLabel, numbers.today, numbers.currency, hidden))

            // Upright the widget is as wide as its minimum and as tall as its maximum.
            val height = size.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT)
            val width = size.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH) - SIDE_PADDING
            val month = numbers.month?.takeIf { height >= MONTH_FROM_HEIGHT && width > 0 && numbers.days.size > 1 }
            views.setViewVisibility(R.id.month, if (month == null) View.GONE else View.VISIBLE)
            views.setViewVisibility(R.id.line, if (month == null) View.GONE else View.VISIBLE)
            if (month != null) {
                views.setTextViewText(R.id.month, line(context, context.getString(R.string.widget_month), month, numbers.currency, hidden))
                views.setImageViewBitmap(R.id.line, drawLine(context, numbers.days, width, height - TEXT_HEIGHT))
            }

            views.setViewVisibility(R.id.arrow, if (busy) View.INVISIBLE else View.VISIBLE)
            views.setViewVisibility(R.id.busy, if (busy) View.VISIBLE else View.GONE)
            val refresh = Intent(REFRESH).setComponent(name(context))
            views.setOnClickPendingIntent(R.id.refresh, PendingIntent.getBroadcast(context, 0, refresh, PendingIntent.FLAG_IMMUTABLE))
            return views
        }

        /** "119'417.07 CHF", the currency smaller and calmer. */
        private fun worth(context: Context, numbers: WidgetNumbers, hidden: Boolean): CharSequence {
            if (hidden) return MASK
            val value = amount(numbers.worth)
            return SpannableString("$value ${numbers.currency}").apply {
                setSpan(RelativeSizeSpan(0.5f), value.length, length, 0)
                setSpan(ForegroundColorSpan(context.getColor(R.color.app_muted)), value.length, length, 0)
            }
        }

        /** "Today  +312.40  +0.26%", the change in its color. */
        private fun line(context: Context, label: String, change: Change, currency: String, hidden: Boolean): CharSequence {
            // The color would tell the sign of a hidden amount; a percent tells it anyway.
            val color = if (hidden && change.pct == null) R.color.app_muted else if (change.value > 0) R.color.app_positive else if (change.value < 0) R.color.app_negative else R.color.app_muted
            return SpannableString("$label  ${change.text(currency, hidden)}").apply { setSpan(ForegroundColorSpan(context.getColor(color)), label.length, length, 0) }
        }

        private fun drawLine(context: Context, days: List<Double>, widthDp: Int, heightDp: Int): Bitmap {
            val density = context.resources.displayMetrics.density
            val bitmap = Bitmap.createBitmap((widthDp * density).toInt(), (heightDp * density).toInt(), Bitmap.Config.ARGB_8888)
            val dot = 3 * density
            val low = days.min()
            val span = (days.max() - low).takeIf { it > 0 }
            fun x(index: Int) = dot + (bitmap.width - 2 * dot) * index / (days.size - 1)
            // A flat month runs through the middle.
            fun y(value: Double) = if (span == null) bitmap.height / 2f else dot + (bitmap.height - 2 * dot) * (1 - (value - low) / span).toFloat()
            val path = Path()
            days.forEachIndexed { index, value -> if (index == 0) path.moveTo(x(0), y(value)) else path.lineTo(x(index), y(value)) }
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = context.getColor(R.color.app_data)
                style = Paint.Style.STROKE
                strokeWidth = 1.75f * density
                strokeJoin = Paint.Join.ROUND
                strokeCap = Paint.Cap.ROUND
            }
            Canvas(bitmap).apply {
                drawPath(path, paint)
                paint.style = Paint.Style.FILL
                drawCircle(x(days.lastIndex), y(days.last()), dot, paint)
            }
            return bitmap
        }
    }

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = update(context)

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, size: Bundle) = draw(context)

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != REFRESH) return super.onReceive(context, intent)
        // Without a network it says so instead of turning its wheel until there is one.
        val online = isOnline(context)
        if (!online) WidgetStore(context).offline = true
        draw(context, busy = online)
        WidgetRefresh.start(context, now = true)
    }

    /** The last widget was removed: its numbers go too. */
    override fun onDisabled(context: Context) {
        WidgetRefresh.stop(context)
        WidgetStore(context).numbers = null
    }
}
