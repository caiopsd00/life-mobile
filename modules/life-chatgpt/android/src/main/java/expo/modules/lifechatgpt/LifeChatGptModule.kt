package expo.modules.lifechatgpt

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlin.concurrent.thread

class LifeChatGptModule : Module() {
    private val lock = Any()
    private var pending: LoopbackLogin? = null

    override fun definition() = ModuleDefinition {
        Name("LifeChatGPT")

        AsyncFunction("prepareLogin") { state: String ->
            require(state.matches(Regex("[A-Za-z0-9_-]{32,128}")))
            synchronized(lock) {
                pending?.close()
                LoopbackLogin(state).also { pending = it }.redirectUri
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
