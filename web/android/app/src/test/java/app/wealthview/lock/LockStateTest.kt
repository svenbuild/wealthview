package app.wealthview.lock

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LockStateTest {
    @Test
    fun `a start of the app is locked, whatever time was picked`() {
        val state = LockState()
        state.back(1_000, 3600)
        assertTrue(state.locked)
    }

    @Test
    fun `without a lock it is open`() {
        val state = LockState()
        state.back(1_000, null)
        assertFalse(state.locked)
    }

    @Test
    fun `asks after the picked time, not before`() {
        val state = LockState().apply { open() }
        state.left(10_000)
        state.back(39_999, 30)
        assertFalse(state.locked)
        state.left(50_000)
        state.back(80_000, 30)
        assertTrue(state.locked)
    }

    @Test
    fun `every time means every time`() {
        val state = LockState().apply { open() }
        state.left(10_000)
        state.back(10_000, 0)
        assertTrue(state.locked)
    }

    @Test
    fun `leaving the locked app does not open it, and the first time counts`() {
        val locked = LockState()
        locked.left(1_000)
        locked.back(1_001, 3600)
        assertTrue(locked.locked)
        val state = LockState().apply { open() }
        state.left(1_000)
        state.left(60_000)
        state.back(61_000, 60)
        assertTrue(state.locked)
    }
}
