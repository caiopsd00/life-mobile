package expo.modules.lifechatgpt

import android.net.ConnectivityManager
import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.IOException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLException
import kotlin.concurrent.thread

class LifeChatGptModule : Module() {
    private val lock = Any()
    private val dictation = LocalDictation { text, level ->
        sendEvent("onDictation", buildMap<String, Any> {
            if (text != null) put("text", text)
            if (level != null) put("level", level.toDouble())
        })
    }
    private var pending: LoopbackLogin? = null

    override fun definition() = ModuleDefinition {
        Name("LifeChatGPT")
        Events("onDictation")

        Function("supportsDictation") { appContext.reactContext?.let(dictation::supported) ?: false }
        AsyncFunction("dictate") { promise: Promise ->
            val context = appContext.reactContext
            if (context == null) promise.reject("DICTATION_UNAVAILABLE", "Abra o Life para usar o microfone.", null)
            else dictation.start(context, promise)
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("finishDictation") { -> dictation.finish() }.runOnQueue(Queues.MAIN)
        AsyncFunction("cancelDictation") { -> dictation.cancel() }.runOnQueue(Queues.MAIN)
        OnDestroy { Handler(Looper.getMainLooper()).post { dictation.cancel() } }

        AsyncFunction("prepareLogin") { state: String ->
            require(state.matches(Regex("[A-Za-z0-9_-]{32,128}")))
            synchronized(lock) {
                pending?.close()
                val returnScheme = if (appContext.reactContext?.packageName == "app.lifemobile.android.dev") {
                    "life-mobile-dev"
                } else "life-mobile"
                LoopbackLogin(state, returnScheme).also { pending = it }.redirectUri
            }
        }

        AsyncFunction("waitForLogin") { uri: String, promise: Promise ->
            val current = synchronized(lock) { pending?.takeIf { it.redirectUri == uri } }
            if (current == null) promise.reject("CHATGPT_LOGIN_ENDED", "A conexão não está mais ativa.", null)
            else thread(name = "life-oauth", isDaemon = true) {
                try { promise.resolve(current.await()) }
                catch (_: Exception) { promise.reject("CHATGPT_LOGIN_ENDED", "A autorização foi cancelada ou expirou.", null) }
                finally { clear(uri) }
            }
        }

        AsyncFunction("cancelLogin") { uri: String -> clear(uri) }

        AsyncFunction("requestOAuth") { path: String, form: String?, promise: Promise ->
            thread(name = "life-oauth-https", isDaemon = true) {
                try {
                    val response = try {
                        requestOAuth(path, form)
                    } catch (dns: UnknownHostException) {
                        // DNS failed before the OAuth request was sent.
                        val context = appContext.reactContext ?: throw dns
                        val network = context.getSystemService(ConnectivityManager::class.java)?.activeNetwork ?: throw dns
                        requestOAuth(path, form) { network.openConnection(it) as HttpsURLConnection }
                    }
                    promise.resolve(mapOf("status" to response.status, "body" to response.body))
                } catch (error: Exception) {
                    val code = when (error) {
                        is UnknownHostException -> "CHATGPT_OAUTH_DNS"
                        is SocketTimeoutException -> "CHATGPT_OAUTH_TIMEOUT"
                        is SSLException -> "CHATGPT_OAUTH_TLS"
                        is IOException -> "CHATGPT_OAUTH_NETWORK"
                        is SecurityException -> "CHATGPT_OAUTH_ANDROID"
                        else -> "CHATGPT_OAUTH_INTERNAL"
                    }
                    promise.reject(code, "O pedido HTTPS do ChatGPT falhou.", null)
                }
            }
        }

        AsyncFunction("verifyIdToken") { token: String, jwks: String, clientId: String, nonce: String? ->
            try { IdTokenVerifier.verify(token, jwks, clientId, nonce) }
            catch (_: Exception) { throw IllegalArgumentException("A identidade devolvida pelo ChatGPT não pôde ser verificada.") }
        }
    }

    private fun clear(uri: String) = synchronized(lock) {
        if (pending?.redirectUri == uri) {
            pending?.close()
            pending = null
        }
    }
}
