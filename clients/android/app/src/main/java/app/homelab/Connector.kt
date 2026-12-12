package app.homelab

import android.util.Base64
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.Callable
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

/**
 * Finds a working way to the Home Lab: the home address first, then Tailscale.
 * Only the pinned certificate is accepted, and the password is only sent once
 * the TLS handshake (and so the pin) has passed.
 */
object Connector {
    data class Probe(val result: String, val fingerprint: String? = null) // ok | auth | cert | down | skipped
    data class Outcome(
        val ok: Boolean, val route: String? = null, val base: String? = null,
        val kind: String? = null, val tried: List<Triple<String, String, String>> = emptyList(),
        val fingerprint: String? = null, val certBase: String? = null,
    )

    fun sha256(der: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(der).joinToString(":") { "%02X".format(it) }

    fun probe(base: String, user: String, pass: String, pin: String, timeoutMs: Int): Probe {
        if (base.isBlank()) return Probe("skipped")
        val url = try { URL(base.trimEnd('/') + "/api/system") } catch (e: Exception) { return Probe("down") }
        if (url.protocol != "https") return Probe("down")
        var seen: String? = null
        val trust = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) =
                throw CertificateException("not a server")
            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                val leaf = chain?.firstOrNull() ?: throw CertificateException("no certificate")
                val fp = sha256(leaf.encoded)
                seen = fp
                if (!fp.equals(pin, ignoreCase = true)) throw CertificateException("certificate pin mismatch")
            }
            override fun getAcceptedIssuers(): Array<X509Certificate> = arrayOf()
        }
        val ssl = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
        var c: HttpsURLConnection? = null
        return try {
            c = (url.openConnection() as HttpsURLConnection).apply {
                sslSocketFactory = ssl.socketFactory
                // a self-signed certificate is not made out to this address: the pin is the check
                hostnameVerifier = HostnameVerifier { _, _ -> true }
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                instanceFollowRedirects = false
                useCaches = false
                setRequestProperty("Authorization", "Basic " + Base64.encodeToString("$user:$pass".toByteArray(), Base64.NO_WRAP))
                setRequestProperty("Accept", "application/json")
            }
            when (c.responseCode) {
                HttpURLConnection.HTTP_OK -> Probe("ok")
                HttpURLConnection.HTTP_UNAUTHORIZED -> Probe("auth")
                else -> Probe("down")
            }
        } catch (e: Exception) {
            val fp = seen
            if (fp != null && !fp.equals(pin, ignoreCase = true)) Probe("cert", fp) else Probe("down")
        } finally {
            try { c?.disconnect() } catch (_: Exception) {}
        }
    }

    /** Try both at once; prefer home. */
    fun best(pool: ExecutorService, lan: String, ts: String, user: String, pass: String, pin: String): Outcome {
        val home = pool.submit(Callable { probe(lan, user, pass, pin, 2500) })
        val away = pool.submit(Callable { probe(ts, user, pass, pin, 7000) })
        val h = try { home.get(10, TimeUnit.SECONDS) } catch (e: Exception) { Probe("down") }
        if (h.result == "ok") { away.cancel(true); return Outcome(true, "home", lan) }
        val t = try { away.get(12, TimeUnit.SECONDS) } catch (e: Exception) { Probe("down") }
        if (t.result == "ok") return Outcome(true, "tailscale", ts)
        val tried = listOf(Triple("home", lan, h.result), Triple("tailscale", ts, t.result))
        if (h.result == "auth" || t.result == "auth") return Outcome(false, kind = "auth", tried = tried)
        if (h.result == "cert") return Outcome(false, kind = "cert", tried = tried, fingerprint = h.fingerprint, certBase = lan)
        if (t.result == "cert") return Outcome(false, kind = "cert", tried = tried, fingerprint = t.fingerprint, certBase = ts)
        return Outcome(false, kind = "down", tried = tried)
    }
}
