package app.wealthview.server

import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.GlobalHistogramBinarizer
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader

/** The text of the QR code in a picture (`points`: ARGB), or null. */
fun readCode(width: Int, height: Int, points: IntArray): String? {
    val picture = RGBLuminanceSource(width, height, points)
    val hints = mapOf(DecodeHintType.TRY_HARDER to true, DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE))
    // Two ways to tell black from white, and the picture turned around (light code on a dark page).
    for (source in listOf(picture, picture.invert())) {
        for (points in listOf(HybridBinarizer(source), GlobalHistogramBinarizer(source))) {
            try {
                return QRCodeReader().decode(BinaryBitmap(points), hints).text
            } catch (_: ReaderException) {
                // The next way.
            }
        }
    }
    return null
}
