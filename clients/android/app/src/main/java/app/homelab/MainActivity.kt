package app.homelab

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.net.http.SslCertificate
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.webkit.HttpAuthHandler
import android.webkit.JavascriptInterface
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONArray
import org.json.JSONObject
import java.security.cert.CertificateFactory
import java.util.concurrent.Executors

/**
 * Home Lab for Android: the Home Lab dashboard in a WebView.
 * - uses the home address on Wi-Fi and Tailscale when away, and switches when the network changes
 * - signs in for you (password encrypted with the phone's keystore)
 * - accepts only the server's pinned self-signed certificate
 */
class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    private lateinit var store: Store
    private val pool = Executors.newCachedThreadPool()
    private val main = Handler(Looper.getMainLooper())

    private data class Route(val route: String, val base: String)
    @Volatile private var current: Route? = null
    @Volatile private var pageUrl: String = ""
    @Volatile private var busy = false
    private var screen = JSONObject().put("kind", "connecting")
    private var pendingPin: String? = null
    private var clearHistoryWhenLoaded = false
    private var lastAuth = 0L
    private var authTries = 0
    private var netCallback: ConnectivityManager.NetworkCallback? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = Store(this)
        web = WebView(this).apply {
            setBackgroundColor(BG)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            settings.setSupportMultipleWindows(false)
            settings.javaScriptCanOpenWindowsAutomatically = false
            settings.allowFileAccess = false // assets still load from file:///android_asset
            settings.userAgentString = settings.userAgentString + " HomeLabAndroid/" + BuildConfig.VERSION_NAME
            addJavascriptInterface(SetupBridge(), "HomeLabSetup")
            addJavascriptInterface(AppBridge(), "HomeLabApp")
            webChromeClient = WebChromeClient()
            webViewClient = Client()
        }
        val root = FrameLayout(this).apply { setBackgroundColor(BG) }
        root.addView(web)
        setContentView(root)
        // Android 15 draws apps under the status and navigation bars: keep the page clear of them and of the keyboard.
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            WindowInsetsCompat.CONSUMED
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) web.goBack() else moveTaskToBack(true)
            }
        })

        watchNetwork()
        if (store.password().isEmpty()) showSetup("first") else connect()
    }

    override fun onResume() {
        super.onResume()
        web.onResume()
        recheck() // the phone may have changed networks while the app was in the background
    }

    override fun onPause() {
        web.onPause() // a dashboard doesn't need to run in the background
        super.onPause()
    }

    override fun onDestroy() {
        netCallback?.let { (getSystemService(CONNECTIVITY_SERVICE) as ConnectivityManager).unregisterNetworkCallback(it) }
        pool.shutdownNow()
        web.destroy()
        super.onDestroy()
    }

    // ------------------------------------------------------------- routing ----
    private fun hostOf(u: String) = try { Uri.parse(u).host?.trim('[', ']') ?: "" } catch (e: Exception) { "" }
    private fun originOf(u: String) = try { Uri.parse(u).let { "${it.scheme}://${it.host}:${if (it.port == -1) 443 else it.port}" } } catch (e: Exception) { "" }
    private fun ourHosts() = setOf(hostOf(store.lan), hostOf(store.ts)).filter { it.isNotEmpty() }.toSet()
    private fun onSetupPage() = pageUrl.startsWith(SETUP)

    private fun showSetup(kind: String, extra: JSONObject? = null) {
        screen = (extra ?: JSONObject()).put("kind", kind)
        if (kind != "settings") current = null
        if (onSetupPage()) web.reload() else web.loadUrl(SETUP)
    }

    private fun openDashboard(r: Route, keepHash: Boolean) {
        var hash = ""
        if (keepHash && pageUrl.startsWith("https")) hash = Uri.parse(pageUrl).fragment?.let { "#$it" } ?: ""
        current = r
        clearHistoryWhenLoaded = true
        web.loadUrl(r.base.trimEnd('/') + "/" + hash)
    }

    private fun outcomeJson(o: Connector.Outcome) = JSONObject().apply {
        put("ok", o.ok)
        o.kind?.let { put("kind", it) }
        o.fingerprint?.let { put("fingerprint", it) }
        o.certBase?.let { put("certBase", it) }
        put("tried", JSONArray().apply { o.tried.forEach { (route, base, result) -> put(JSONObject().put("route", route).put("base", base).put("result", result)) } })
    }

    /** Find the best route and show the dashboard, or the right screen if that fails. */
    private fun connect(quiet: Boolean = false, keepHash: Boolean = true, done: ((Connector.Outcome) -> Unit)? = null) {
        if (busy) return
        busy = true
        if (!quiet && done == null) showSetup("connecting")
        val lan = store.lan; val ts = store.ts; val user = store.user; val pass = store.password(); val pin = store.pin
        pool.execute {
            val o = Connector.best(pool, lan, ts, user, pass, pin)
            main.post {
                busy = false
                if (isFinishing || isDestroyed) return@post
                when {
                    done != null -> done(o)
                    o.ok -> if (current?.base != o.base || onSetupPage()) openDashboard(Route(o.route!!, o.base!!), keepHash)
                    else -> {
                        if (o.kind == "cert") pendingPin = o.fingerprint
                        showSetup(o.kind ?: "down", outcomeJson(o))
                    }
                }
            }
        }
    }

    /** Quiet check after a network change: move to home when it's back, or find another route if this one died. */
    private fun recheck() {
        val cur = current ?: return
        if (busy) return
        val lan = store.lan; val user = store.user; val pass = store.password(); val pin = store.pin
        pool.execute {
            if (cur.route == "tailscale" && lan.isNotBlank() &&
                Connector.probe(lan, user, pass, pin, 2500).result == "ok"
            ) {
                main.post { if (current == cur) openDashboard(Route("home", lan), true) }
                return@execute
            }
            if (Connector.probe(cur.base, user, pass, pin, 6000).result != "ok") main.post { if (current == cur) connect(quiet = true) }
        }
    }

    private var pendingRecheck: Runnable? = null
    private fun watchNetwork() {
        val cm = getSystemService(CONNECTIVITY_SERVICE) as ConnectivityManager
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) = soon()
            override fun onLost(network: Network) = soon()
            private fun soon() {
                main.post {
                    pendingRecheck?.let { main.removeCallbacks(it) }
                    pendingRecheck = Runnable { if (current != null) recheck() else if (screen.optString("kind") == "down" && onSetupPage()) connect() }
                    main.postDelayed(pendingRecheck!!, 2500)
                }
            }
        }
        cm.registerDefaultNetworkCallback(cb)
        netCallback = cb
    }

    // ------------------------------------------------------- page bridges ----
    private fun reply(json: JSONObject) {
        val js = "window.__hlDone && window.__hlDone(" + json.toString() + ")"
        main.post { if (onSetupPage()) web.evaluateJavascript(js, null) }
    }

    /** Only the bundled connect screen may use these. */
    inner class SetupBridge {
        @JavascriptInterface
        fun getConfig(): String {
            if (!onSetupPage()) return "{}"
            return JSONObject(screen.toString())
                .put("lan", store.lan).put("ts", store.ts).put("user", store.user)
                .put("hasPassword", store.password().isNotEmpty())
                .put("canCancel", current != null)
                .put("firstTime", store.pin.isEmpty())
                .put("version", BuildConfig.VERSION_NAME).put("platform", "android")
                .toString()
        }

        @JavascriptInterface
        fun connect(json: String) {
            if (!onSetupPage()) return
            val c = try { JSONObject(json) } catch (e: Exception) { return }
            val lan = c.optString("lan").trim(); val ts = c.optString("ts").trim(); val user = c.optString("user").trim()
            val typed = c.optString("pass")
            main.post {
                val pass = typed.ifEmpty { store.password() }
                store.lan = lan; store.ts = ts; store.user = user
                busy = true
                pool.execute {
                    val o = Connector.best(pool, lan, ts, user, pass, store.pin)
                    main.post {
                        busy = false
                        // only keep a new password once the server didn't reject it
                        if (typed.isNotEmpty() && o.kind != "auth") store.setPassword(typed)
                        if (o.ok) openDashboard(Route(o.route!!, o.base!!), false)
                        else {
                            if (o.kind == "cert") pendingPin = o.fingerprint
                            screen = outcomeJson(o)
                            reply(outcomeJson(o))
                        }
                    }
                }
            }
        }

        @JavascriptInterface
        fun trustNewCert() {
            if (!onSetupPage()) return
            main.post {
                val fp = pendingPin ?: return@post reply(JSONObject().put("ok", false).put("kind", "down"))
                store.pin = fp
                pendingPin = null
                connect(done = { o ->
                    if (o.ok) openDashboard(Route(o.route!!, o.base!!), false)
                    else { screen = outcomeJson(o); reply(outcomeJson(o)) }
                })
            }
        }

        @JavascriptInterface
        fun cancel() {
            if (!onSetupPage()) return
            main.post { connect(keepHash = false) }
        }
    }

    /** For the Home Lab page: how we're connected, and a way to open these settings. */
    inner class AppBridge {
        @JavascriptInterface
        fun route(): String = if (current != null && !onSetupPage()) current!!.route else ""

        @JavascriptInterface
        fun openSettings() {
            main.post { if (current != null && !onSetupPage()) showSetup("settings", JSONObject().put("canCancel", true)) }
        }
    }

    // -------------------------------------------------------------- client ----
    private inner class Client : WebViewClient() {
        override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
            pageUrl = url
        }

        override fun onPageFinished(view: WebView, url: String) {
            pageUrl = url
            if (clearHistoryWhenLoaded && url.startsWith("https")) {
                clearHistoryWhenLoaded = false
                view.clearHistory() // back shouldn't return to the connect screen
            }
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
            pageUrl = url
        }

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url.toString()
            if (url.startsWith(SETUP)) return false
            val cur = current
            if (cur != null && originOf(url) == originOf(cur.base)) return false // pages of the Home Lab stay in the app
            try {
                startActivity(Intent(Intent.ACTION_VIEW, request.url).addCategory(Intent.CATEGORY_BROWSABLE))
            } catch (e: ActivityNotFoundException) { /* nothing can open it */ }
            return true
        }

        @SuppressLint("WebViewClientOnReceivedSslError")
        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
            val der = certDer(error.certificate)
            val host = hostOf(error.url)
            if (der != null && host in ourHosts() && Connector.sha256(der).equals(store.pin, ignoreCase = true)) {
                handler.proceed() // our pinned self-signed certificate
            } else {
                handler.cancel()
                if (host in ourHosts()) connect() // shows the "certificate changed" screen
            }
        }

        override fun onReceivedHttpAuthRequest(view: WebView, handler: HttpAuthHandler, host: String, realm: String) {
            if (host.trim('[', ']') !in ourHosts()) return handler.cancel()
            val now = SystemClock.elapsedRealtime()
            authTries = if (now - lastAuth < 8000) authTries + 1 else 1
            lastAuth = now
            if (authTries > 2) { handler.cancel(); showSetup("auth") } else handler.proceed(store.user, store.password())
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame && !request.url.toString().startsWith(SETUP)) connect()
        }
    }

    private fun certDer(cert: SslCertificate?): ByteArray? {
        cert ?: return null
        return try {
            if (Build.VERSION.SDK_INT >= 29) cert.x509Certificate?.encoded
            else SslCertificate.saveState(cert).getByteArray("x509-certificate")?.let {
                CertificateFactory.getInstance("X.509").generateCertificate(it.inputStream()).encoded
            }
        } catch (e: Exception) { null }
    }

    companion object {
        private const val SETUP = "file:///android_asset/setup.html"
        private val BG = Color.parseColor("#0A0B0F")
    }
}
