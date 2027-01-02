package app.wealthview.lock

/** When the app asks who is there. One for the whole process: Android may make a new screen of the same app. */
class LockState {
    /** Nobody opened the app since it started. */
    var locked = true
        private set

    /** When the open app was left (ms); null: it is on the screen. */
    private var leftAt: Long? = null

    fun left(now: Long) {
        if (!locked && leftAt == null) leftAt = now
    }

    /** On the screen again. `seconds`: how long it may be away; null: the lock is off. */
    fun back(now: Long, seconds: Int?) {
        val away = leftAt?.let { now - it }
        leftAt = null
        if (seconds == null) locked = false
        else if (away != null && away >= seconds * 1000L) locked = true
    }

    fun open() {
        locked = false
        leftAt = null
    }
}
