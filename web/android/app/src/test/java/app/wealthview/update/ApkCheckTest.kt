package app.wealthview.update

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ApkCheckTest {
    private val installed = AppFile("org.example.app", 10052, setOf("key"))

    private fun problem(update: AppFile?) = problemOf(update, installed, 10053)?.code

    @Test
    fun onlyAnUpdateOfThisVeryAppReachesTheInstaller() {
        assertNull(problem(AppFile("org.example.app", 10053, setOf("key"))))
        // The key was changed the way Android allows: the file proves the earlier one.
        assertNull(problem(AppFile("org.example.app", 10053, setOf("new key", "key"))))
        // Android could not read the key: the installer compares it anyway.
        assertNull(problem(AppFile("org.example.app", 10053, emptySet())))

        assertEquals("broken", problem(null))
        assertEquals("other_app", problem(AppFile("org.evil.app", 10053, setOf("key"))))
        assertEquals("other_version", problem(AppFile("org.example.app", 10054, setOf("key"))))
        assertEquals("other_key", problem(AppFile("org.example.app", 10053, setOf("another key"))))
    }
}
