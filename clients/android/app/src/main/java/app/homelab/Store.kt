package app.homelab

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Settings. The password is encrypted with a key that never leaves the phone's keystore. */
class Store(context: Context) {
    private val prefs = context.getSharedPreferences("homelab", Context.MODE_PRIVATE)

    var lan: String
        get() = prefs.getString("lan", DEFAULT_LAN)!!
        set(v) = prefs.edit().putString("lan", v).apply()
    var ts: String
        get() = prefs.getString("ts", DEFAULT_TS)!!
        set(v) = prefs.edit().putString("ts", v).apply()
    var user: String
        get() = prefs.getString("user", DEFAULT_USER)!!
        set(v) = prefs.edit().putString("user", v).apply()
    /** SHA-256 fingerprint of the server certificate we trust ("AB:CD:…"). */
    var pin: String
        get() = prefs.getString("pin", DEFAULT_PIN)!!
        set(v) = prefs.edit().putString("pin", v).apply()

    fun password(): String {
        val saved = prefs.getString("pass", null) ?: return ""
        return try {
            val (iv, ct) = saved.split(":").map { Base64.decode(it, Base64.NO_WRAP) }
            val c = Cipher.getInstance("AES/GCM/NoPadding")
            c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
            String(c.doFinal(ct), Charsets.UTF_8)
        } catch (e: Exception) {
            "" // key gone (e.g. app data restored elsewhere): ask again
        }
    }

    fun setPassword(p: String) {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key())
        val ct = c.doFinal(p.toByteArray(Charsets.UTF_8))
        prefs.edit().putString(
            "pass", Base64.encodeToString(c.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP)
        ).apply()
    }

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return gen.generateKey()
    }

    companion object {
        private const val ALIAS = "homelab-password"
        // set per edition in build.gradle.kts (empty in the general edition)
        val DEFAULT_LAN: String = BuildConfig.DEFAULT_LAN
        val DEFAULT_TS: String = BuildConfig.DEFAULT_TS
        val DEFAULT_USER: String = BuildConfig.DEFAULT_USER
        val DEFAULT_PIN: String = BuildConfig.DEFAULT_PIN
    }
}
