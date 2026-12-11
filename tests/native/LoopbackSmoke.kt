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
        check(page.contains("color-scheme") && page.contains("#d3eb15") && page.contains("Referrer-Policy: no-referrer"))
        check(result.get(2, TimeUnit.SECONDS)["code"] == "fixture-code")
    }
    LoopbackLogin(state).use { login ->
        val result = FutureTask { runCatching { login.await() }.isFailure }
        thread(isDaemon = true) { result.run() }
        login.close()
        check(result.get(2, TimeUnit.SECONDS))
    }
    LoopbackLogin(state, "life-mobile-dev").use { login ->
        val uri = URI.create(login.redirectUri)
        val result = FutureTask { login.await() }
        thread(isDaemon = true) { result.run() }
        val page = Socket(uri.host, uri.port).use { socket ->
            socket.soTimeout = 3000
            socket.getOutputStream().write(
                "GET /auth/callback?state=$state&code=dev-code HTTP/1.1\r\nHost: ${uri.host}:${uri.port}\r\nConnection: close\r\n\r\n".toByteArray()
            )
            socket.getInputStream().bufferedReader().readText()
        }
        check(page.startsWith("HTTP/1.1 200"))
        check(page.contains("life-mobile-dev://chatgpt-return") && !page.contains("life-mobile://chatgpt-return"))
        check(result.get(2, TimeUnit.SECONDS)["code"] == "dev-code")
    }
    println("Loopback: estado, host, cancelamento e retorno às versões Life e Life Dev OK")
}
