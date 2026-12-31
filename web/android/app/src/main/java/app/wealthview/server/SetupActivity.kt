package app.wealthview.server

import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Bundle
import android.provider.MediaStore
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import app.wealthview.MainActivity
import app.wealthview.tellsOldWebView
import com.getcapacitor.BridgeActivity
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import kotlin.concurrent.thread

/** Asks for the address of the server. A web view of its own: only the page inside the APK ever reaches SetupPlugin. */
class SetupActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(SetupPlugin::class.java)
        super.onCreate(savedInstanceState)
    }

    override fun load() {
        if (tellsOldWebView()) return
        if (ServerAddress.fixed(this) != null) return finish()
        config = shellConfig(this, null)
        super.load()
        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() = finish()
            },
        )
    }
}

@CapacitorPlugin(name = "Setup")
class SetupPlugin : Plugin() {
    private val working = mutableSetOf<String>()

    /** state(): { address?, camera }: the address so far; the phone has a camera app. */
    @PluginMethod
    fun state(call: PluginCall) {
        val camera = Intent(MediaStore.ACTION_IMAGE_CAPTURE).resolveActivity(context.packageManager) != null
        call.resolve(JSObject().put("address", ServerAddress.of(context)).put("camera", camera))
    }

    /** check({ address }): { address, problem?, to? }. */
    @PluginMethod
    fun check(call: PluginCall) {
        val address = call.getString("address").orEmpty()
        check(context, address) {
            if (!it.has("problem")) synchronized(working) { working.add(address) }
            call.resolve(it)
        }
    }

    /** save({ address }): one that was checked; the app starts again with it. */
    @PluginMethod
    fun save(call: PluginCall) {
        val address = call.getString("address").orEmpty()
        if (!synchronized(working) { address in working }) return call.reject("Check the address first")
        activity.runOnUiThread {
            ServerAddress.change(context, address)
            activity.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK))
            call.resolve()
        }
    }

    private fun photo() = File(context.cacheDir, "code/code.jpg")

    /**
     * scan(): { text? }: the code in a photo taken with the camera app; "" when there is none. Android has no scanner every
     * phone brings, and a live picture would need the right to use the camera.
     */
    @PluginMethod
    fun scan(call: PluginCall) {
        photo().parentFile?.mkdirs()
        val target = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", photo())
        val camera = Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, target).addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        try {
            startActivityForResult(call, camera, "photoTaken")
        } catch (_: ActivityNotFoundException) {
            call.reject("This phone has no camera app")
        }
    }

    @ActivityCallback
    private fun photoTaken(call: PluginCall?, @Suppress("UNUSED_PARAMETER") result: ActivityResult) {
        if (call == null) return
        thread {
            val file = photo()
            // Nothing written: went back without a photo.
            val answer = if (file.length() == 0L) JSObject() else JSObject().put("text", runCatching { small(file)?.let(::codeIn) }.getOrNull().orEmpty())
            file.delete()
            call.resolve(answer)
        }
    }

    /** The photo in at most about 2000 points: enough for the code, and it fits into memory. */
    private fun small(file: File): Bitmap? {
        val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, size)
        return BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = maxOf(1, maxOf(size.outWidth, size.outHeight) / 2000) })
    }

    private fun codeIn(photo: Bitmap): String? {
        val points = IntArray(photo.width * photo.height)
        photo.getPixels(points, 0, photo.width, 0, 0, photo.width, photo.height)
        return readCode(photo.width, photo.height, points)
    }
}
