package app.wealthview.server

import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import kotlin.math.cos
import kotlin.math.sin
import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ReadCodeTest {
    private val address = "https://wealth.example.org"
    private val size = 900

    /** A photo of a screen: the code small in the middle, turned, darker to one side, with the noise of a camera. */
    private fun photo(degrees: Double, light: Int = 230, dark: Int = 25): IntArray {
        val code = QRCodeWriter().encode(address, BarcodeFormat.QR_CODE, 400, 400)
        val random = Random(1)
        val angle = Math.toRadians(degrees)
        return IntArray(size * size) { at ->
            val x = at % size - size / 2
            val y = at / size - size / 2
            val codeX = (x * cos(angle) + y * sin(angle)).toInt() + 200
            val codeY = (y * cos(angle) - x * sin(angle)).toInt() + 200
            val point = if (codeX in 0 until 400 && codeY in 0 until 400 && code[codeX, codeY]) dark else light
            val gray = (point - (at % size) * 40 / size + random.nextInt(-20, 20)).coerceIn(0, 255)
            (0xff shl 24) or (gray shl 16) or (gray shl 8) or gray
        }
    }

    @Test
    fun readsTheAddressOutOfAPhoto() {
        for (degrees in listOf(0.0, 8.0, 90.0, 135.0, 180.0)) assertEquals("$degrees", address, readCode(size, size, photo(degrees)))
        assertEquals("light on dark", address, readCode(size, size, photo(5.0, light = 30, dark = 235)))
    }

    @Test
    fun aPhotoWithoutACodeHasNoText() {
        assertNull(readCode(size, size, IntArray(size * size) { -1 }))
        val random = Random(2)
        assertNull(readCode(size, size, IntArray(size * size) { random.nextInt() }))
    }
}
