package app.wealthview.update

import android.content.Context
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import java.io.File
import java.security.MessageDigest

/** `signers`: SHA-256 of the certificates it is signed with (also earlier ones after a change of the key); empty: Android did not say. */
class AppFile(val id: String, val versionCode: Long, val signers: Set<String>)

/**
 * Why a downloaded file is no update of the installed app, or null. Android only compares the key of an app with the same id:
 * a file with another id would be installed as a new app beside this one.
 */
fun problemOf(update: AppFile?, installed: AppFile, versionCode: Int): UpdateException? = when {
    update == null -> UpdateException("broken", "The downloaded file is not an Android app")
    update.id != installed.id -> UpdateException("other_app", "The update on this server is for another app (${update.id})")
    update.versionCode != versionCode.toLong() -> UpdateException("other_version", "The server sent a different version than announced")
    update.signers.isNotEmpty() && !update.signers.containsAll(installed.signers) ->
        UpdateException("other_key", "The update on this server isn't signed by this app's developer. Get the new version from wherever you installed this one")
    else -> null
}

@Suppress("DEPRECATION")
private val SIGNERS = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES

fun updateIn(manager: PackageManager, file: File): AppFile? = manager.getPackageArchiveInfo(file.path, SIGNERS)?.let { appFile(it, withEarlier = true) }

fun installedApp(context: Context): AppFile = appFile(context.packageManager.getPackageInfo(context.packageName, SIGNERS), withEarlier = false)

@Suppress("DEPRECATION")
private fun appFile(info: PackageInfo, withEarlier: Boolean): AppFile {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return AppFile(info.packageName, info.versionCode.toLong(), digests(info.signatures))
    val signing = info.signingInfo
    val earlier = if (withEarlier && signing?.hasMultipleSigners() == false) signing.signingCertificateHistory else null
    return AppFile(info.packageName, info.longVersionCode, digests(signing?.apkContentsSigners) + digests(earlier))
}

private fun digests(signatures: Array<android.content.pm.Signature>?): Set<String> =
    signatures.orEmpty().map { signature -> MessageDigest.getInstance("SHA-256").digest(signature.toByteArray()).joinToString("") { "%02x".format(it) } }.toSet()
