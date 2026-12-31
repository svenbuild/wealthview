package app.wealthview.widget

import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Test

private const val OVERVIEW = """{
  "currency": "CHF", "asOf": "2026-12-30T13:32:00.000Z",
  "tiles": { "netWorth": 119417.074, "changeToday": { "value": -312.4, "pct": -0.0031, "pctOfMoneyIn": -0.0026 }, "changeRange": { "value": 880.12, "pct": -0.01, "pctOfMoneyIn": 0.0074 } },
  "chart": { "days": ["2026-12-28", "2026-12-29", "2026-12-30"], "series": [{ "key": "netInvested", "values": [1, 1, 1] }, { "key": "netWorth", "values": [null, 118000.5, 119417.074] }] }
}"""

class WidgetNumbersTest {
    private val zurich = ZoneId.of("Europe/Zurich")

    @Test
    fun readsTheOverviewAndKeepsIt() {
        val read = WidgetNumbers.fromOverview(OVERVIEW)
        for (numbers in listOf(read, WidgetNumbers.fromJson(read.toJson()))) {
            assertEquals("119'417.07", amount(numbers.worth))
            assertEquals("-312.40  -0.26%", numbers.today.text("CHF", hidden = false))
            assertEquals("+880.12  +0.74%", numbers.month!!.text("CHF", hidden = false))
            assertEquals(listOf(118000.5, 119417.074), numbers.days)
            assertEquals(Instant.parse("2026-12-30T13:32:00Z"), numbers.asOf)
        }
    }

    @Test
    fun writesAmountsLikeTheApp() {
        assertEquals("1'234'567.90", amount(1234567.895))
        assertEquals("999.00", amount(999.0))
        assertEquals("-1'000.00", amount(-1000.0))
        assertEquals("0.00", amount(-0.001))
    }

    @Test
    fun hidesAmountsButNotPercents() {
        assertEquals("+0.26%", Change(312.4, 0.0026).text("CHF", hidden = true))
        assertEquals(MASK, Change(312.4, null).text("CHF", hidden = true))
    }

    @Test
    fun leavesOutAPercentThatContradictsTheAmount() {
        assertEquals("+312.40", Change(312.4, -0.0026).text("CHF", hidden = false))
        assertEquals("0.00  0.00%", Change(0.0, 0.0).text("CHF", hidden = false))
    }

    @Test
    fun anOldNumberShowsItsDay() {
        val asOf = Instant.parse("2026-12-29T22:59:00Z")
        assertEquals("23:59", ageOf(asOf, Instant.parse("2026-12-29T22:59:30Z"), zurich))
        assertEquals("29 Dec", ageOf(asOf, Instant.parse("2026-12-29T23:00:00Z"), zurich))
    }
}
