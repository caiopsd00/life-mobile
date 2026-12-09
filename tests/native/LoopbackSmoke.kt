package expo.modules.lifechatgpt

import java.net.Socket
import java.net.URI
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

fun main() {
    val state = "t".repeat(64)
    LoopbackLogin(state).use { login ->
        val uri = URI.create(login.redirectUri)
        check(uri.host == "127.0.0.1" && uri.path == "/auth/callback")
        val result = FutureTask { login.await() }
        thread(isDaemon = true) { result.run() }
        fun request(path: String, host: String = "127.0.0.1:${uri.port}"): String {
            return Socket(uri.host, uri.port).use { s ->
                s.soTimeout = 3000
                s.getOutputStream().write("GET $path HTTP/1.1\r\nHost: $host\r\nConnection: close\r\n\r\n".toByteArray())
                s.getInputStream().bufferedReader().readText()
            }
        }
        check(request("/auth/callback?state=wrong&code=fake").startsWith("HTTP/1.1 400"))
        check(request("/wrong?state=$state&code=fake").startsWith("HTTP/1.1 400"))
        check(request("/auth/callback?state=$state&code=fake", "wrong.example").startsWith("HTTP/1.1 400"))
        check(!result.isDone)
        val page = request("/auth/callback?state=$state&code=fixture-code&client_id=oaiapp_fixture")
        check(page.startsWith("HTTP/1.1 200") && page.contains("Cache-Control: no-store") && page.contains("life-mobile://chatgpt-return") && !page.contains("fixture-code"))
        check(result.get(2, TimeUnit.SECONDS)["code"] == "fixture-code")
    }
    LoopbackLogin(state).use { login ->
        val result = FutureTask { runCatching { login.await() }.isFailure }
        thread(isDaemon = true) { result.run() }
        login.close()
        check(result.get(2, TimeUnit.SECONDS))
    }
    println("Loopback: callback, autenticação por state, host, cancelamento e resposta sem credenciais OK")
}
