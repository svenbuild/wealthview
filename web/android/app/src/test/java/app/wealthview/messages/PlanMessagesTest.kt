package app.wealthview.messages

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private const val ANSWER = """{
  "messages": [
    { "id": 7, "kind": "taken", "title": "CHF 500 taken from savings", "text": "Which pot?", "hiddenTitle": "Money taken from savings", "path": "/plan", "answers": [
      { "entryId": "bank:a/1 b", "label": "Car", "to": { "goalId": "g1" } },
      { "entryId": "bank:a/1 b", "label": "Taxes", "to": "taxes" },
      { "entryId": "bank:a/1 b", "label": "Trip", "to": { "goalId": "g2" } },
      { "entryId": "bank:a/1 b", "label": "Too many", "to": "free" }
    ] },
    { "id": 9, "kind": "a new kind", "title": "Salary is here", "text": "CHF 100 a day", "hiddenTitle": "Salary is here", "path": "/plan", "answers": [] }
  ],
  "last": 9, "hideAmounts": true
}"""

class PlanMessagesTest {
    @Test
    fun readsMessagesAndTheirAnswers() {
        val read = PlanMessages.fromAnswer(ANSWER)
        assertEquals(9L, read.last)
        assertTrue(read.hideAmounts)
        assertEquals(listOf(7, 9), read.messages.map { it.id })
        val question = read.messages.first()
        // As it comes back from a tapped button.
        for (message in listOf(question, PlanMessage(JSONObject(question.json.toString())))) {
            assertEquals("CHF 500 taken from savings", message.title)
            assertEquals("Money taken from savings", message.hiddenTitle)
            assertEquals("/plan", message.path)
            assertEquals(listOf("Car", "Taxes", "Trip"), message.answers.map { it.label })
            assertEquals("/api/plan/answers/bank%3Aa%2F1%20b", message.answers[0].path)
            assertEquals("""{"to":{"goalId":"g1"}}""", message.answers[0].body())
            assertEquals("""{"to":"taxes"}""", message.answers[1].body())
        }
    }

    @Test
    fun takesATypedAnswerOnlyToThePlan() {
        val typed = PlanMessage.Answer(JSONObject("""{ "label": "Write", "path": "/api/plan/shops/a%20b", "body": { "category": null }, "input": "text" }"""))
        assertEquals("/api/plan/shops/a%20b", typed.path)
        assertEquals("Zahnarzt \"Muster\"", JSONObject(typed.body("Zahnarzt \"Muster\"")).getString("text"))
        // Another address of the server is not taken.
        assertEquals("/api/plan/answers/e", PlanMessage.Answer(JSONObject("""{ "label": "x", "path": "/api/settings", "entryId": "e", "to": "taxes" }""")).path)
    }

    @Test
    fun asksForThoseAfterTheLastOne() {
        assertEquals("/api/plan/messages", messagesPath(null))
        assertEquals("/api/plan/messages?after=0", messagesPath(0))
        assertEquals("/api/plan/messages?after=9", messagesPath(9))
    }
}
