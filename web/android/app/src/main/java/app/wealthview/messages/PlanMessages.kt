package app.wealthview.messages

import java.net.URLEncoder
import org.json.JSONArray
import org.json.JSONObject

// Plain JVM part of the messages (DESIGN.md 2.11), unit tested without Android: what the server's answer says
// (shared/src/plan.ts, PlanMessagesResponse).

/** Android shows no more buttons in a notification. */
private const val MAX_ANSWERS = 3

/** Without a last one the server sends no messages, only `last`: a new phone starts from now. */
fun messagesPath(last: Long?): String = "/api/plan/messages" + if (last == null) "" else "?after=$last"

class PlanMessages(val messages: List<PlanMessage>, val last: Long, val hideAmounts: Boolean) {
    companion object {
        fun fromAnswer(answer: String): PlanMessages {
            val json = JSONObject(answer)
            return PlanMessages(json.getJSONArray("messages").objects().map(::PlanMessage), json.getLong("last"), json.getBoolean("hideAmounts"))
        }
    }
}

class PlanMessage(val json: JSONObject) {
    val id = json.getInt("id")
    val title: String = json.getString("title")
    val text: String = json.getString("text")
    /** Without any amount. */
    val hiddenTitle: String = json.getString("hiddenTitle")
    val path: String = json.getString("path")
    val answers: List<Answer> = json.getJSONArray("answers").objects().take(MAX_ANSWERS).map(::Answer)

    /**
     * A button: PUT `body(typed)` to `path`. The answers to a question of the plan have `entryId` and `to`; any other names its
     * own `path` below /api/plan/ and `body`. With `input` the button opens a field to type in: the text goes into that
     * field of the body.
     */
    class Answer(json: JSONObject) {
        val label: String = json.getString("label")
        val path: String = json.optString("path").takeIf { it.startsWith("/api/plan/") }
            ?: ("/api/plan/answers/" + URLEncoder.encode(json.getString("entryId"), "UTF-8").replace("+", "%20"))
        val input: String? = json.optString("input").ifEmpty { null }
        private val fixed = (json.optJSONObject("body") ?: JSONObject().put("to", json.opt("to"))).toString()

        fun body(typed: String? = null): String = JSONObject(fixed).apply { if (input != null) put(input, typed.orEmpty()) }.toString()
    }
}

private fun JSONArray.objects() = List(length()) { getJSONObject(it) }
