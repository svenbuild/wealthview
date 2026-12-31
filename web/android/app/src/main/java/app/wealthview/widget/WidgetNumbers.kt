package app.wealthview.widget

import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs
import kotlin.math.sign
import org.json.JSONArray
import org.json.JSONObject

// Plain JVM part of the home screen widget (DESIGN.md 2.10), unit tested without Android: which numbers of the server's
// overview the widget shows, how they are kept on the phone and how they read. Same rules as in the web app
// (web/src/components/format.ts, derive.ts).

/** Always the same number of dots, so the length never tells the size of an amount. */
const val MASK = "••••••"

class Change(val value: Double, pct: Double?) {
    /** The percent beside an amount: left out when its sign contradicts the amount. */
    val pct: Double? = pct?.takeIf { it == 0.0 || sign(it) == sign(value) }

    fun text(currency: String, hidden: Boolean): String {
        val percent = pct?.let { signed(it * 100) + "%" }
        if (hidden) return percent ?: MASK
        return listOfNotNull(signed(value), percent).joinToString("  ")
    }
}

class WidgetNumbers(
    val worth: Double,
    val currency: String,
    val today: Change,
    val month: Change?,
    /** The net worth of each day of the month, for the line. */
    val days: List<Double>,
    val asOf: Instant,
) {
    fun toJson(): String = JSONObject()
        .put("worth", worth)
        .put("currency", currency)
        .put("today", json(today))
        .put("month", month?.let(::json) ?: JSONObject.NULL)
        .put("days", JSONArray(days))
        .put("asOf", asOf.toString())
        .toString()

    companion object {
        fun fromJson(text: String): WidgetNumbers {
            val saved = JSONObject(text)
            val days = saved.getJSONArray("days")
            return WidgetNumbers(
                saved.getDouble("worth"),
                saved.getString("currency"),
                change(saved.getJSONObject("today"), "pct")!!,
                change(saved.optJSONObject("month"), "pct"),
                List(days.length()) { days.getDouble(it) },
                Instant.parse(saved.getString("asOf")),
            )
        }

        /** The answer of GET /api/overview?range=1M (shared/src/api.ts, OverviewResponse). */
        fun fromOverview(answer: String): WidgetNumbers {
            val overview = JSONObject(answer)
            val tiles = overview.getJSONObject("tiles")
            val series = overview.getJSONObject("chart").getJSONArray("series")
            val worth = (0 until series.length()).map { series.getJSONObject(it) }.firstOrNull { it.getString("key") == "netWorth" }?.getJSONArray("values")
            return WidgetNumbers(
                tiles.getDouble("netWorth"),
                overview.getString("currency"),
                change(tiles.getJSONObject("changeToday"), "pctOfMoneyIn")!!,
                change(tiles.getJSONObject("changeRange"), "pctOfMoneyIn"),
                worth?.let { values -> (0 until values.length()).filter { !values.isNull(it) }.map { values.getDouble(it) } }.orEmpty(),
                Instant.parse(overview.getString("asOf")),
            )
        }

        private fun json(change: Change) = JSONObject().put("value", change.value).put("pct", change.pct ?: JSONObject.NULL)

        private fun change(from: JSONObject?, pct: String): Change? {
            if (from == null || from.isNull("value")) return null
            return Change(from.getDouble("value"), if (from.isNull(pct)) null else from.getDouble(pct))
        }
    }
}

/** 1'234.56. */
fun amount(value: Double): String {
    val digits = BigDecimal(abs(value)).setScale(2, RoundingMode.HALF_UP).toPlainString()
    val grouped = digits.substringBefore('.').replace(Regex("\\B(?=(\\d{3})+$)"), "'")
    val minus = if (value < 0 && digits != "0.00") "-" else ""
    return "$minus$grouped.${digits.substringAfter('.')}"
}

private fun signed(value: Double): String = (if (value > 0) "+" else "") + amount(value)

/** "14:32" on the same day, "29 Dec" later: an old number never looks like one of today. */
fun ageOf(asOf: Instant, now: Instant, zone: ZoneId): String {
    val time = asOf.atZone(zone)
    val pattern = if (isToday(asOf, now, zone)) "HH:mm" else "d MMM"
    return DateTimeFormatter.ofPattern(pattern, Locale.ENGLISH).format(time)
}

fun isToday(asOf: Instant, now: Instant, zone: ZoneId): Boolean = asOf.atZone(zone).toLocalDate() == now.atZone(zone).toLocalDate()
