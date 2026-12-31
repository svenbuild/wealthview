package app.wealthview

import android.content.ComponentName
import android.content.Context

/** One of the classes Android remembers by name: named after the app id (build.gradle, `remembered`). */
fun Context.remembered(name: String) = ComponentName(packageName, "$packageName.$name")
