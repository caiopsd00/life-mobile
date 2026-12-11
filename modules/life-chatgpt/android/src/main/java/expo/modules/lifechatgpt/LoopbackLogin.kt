package expo.modules.lifechatgpt

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean

internal class LoopbackLogin(private val state: String, private val returnScheme: String = "life-mobile") : AutoCloseable {
    private val server = ServerSocket().apply {
        bind(InetSocketAddress(InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1)), 0), 4)
        soTimeout = 1000
    }
    private val deadline = System.nanoTime() + 180_000_000_000L
    private val waiting = AtomicBoolean(false)
    val redirectUri = "http://127.0.0.1:${server.localPort}/auth/callback"

    override fun close() = server.close()

    fun await(): Map<String, String> {
        check(waiting.compareAndSet(false, true)) { "A conexão já está em andamento." }
        while (!server.isClosed && System.nanoTime() < deadline) {
            val socket = try { server.accept() } catch (_: SocketTimeoutException) { continue }
            val result = socket.use { client ->
                client.soTimeout = 1500
                try { consume(client) } catch (_: IOException) { null } catch (_: IllegalArgumentException) { null }
            }
            if (result != null) return result
        }
        throw IOException("A autorização foi cancelada ou expirou.")
    }

    private fun consume(client: Socket): Map<String, String>? {
        val input = BufferedInputStream(client.getInputStream())
        val line = line(input, 8192) ?: return null
        val parts = line.split(' ')
        if (parts.size != 3 || parts[0] != "GET" || !parts[2].startsWith("HTTP/1.")) return null
        var host: String? = null
        var headerBytes = 0
        while (true) {
            val header = line(input, 4096) ?: return null
            if (header.isEmpty()) break
            headerBytes += header.length + 2
            if (headerBytes > 16_384 || System.nanoTime() >= deadline) return null
            if (header.substringBefore(':').equals("Host", ignoreCase = true)) {
                if (host != null) return null
                host = header.substringAfter(':').trim()
            }
        }
        val uri = URI.create(parts[1])
        if (host != "127.0.0.1:${server.localPort}" || uri.isAbsolute || uri.rawAuthority != null || uri.rawPath != "/auth/callback") {
            reply(client, false)
            return null
        }
        val allowed = setOf("state", "code", "client_id", "error")
        val params = mutableMapOf<String, String>()
        for (pair in uri.rawQuery.orEmpty().split('&')) {
            val key = URLDecoder.decode(pair.substringBefore('='), "UTF-8")
            if (key !in allowed) continue
            if (params.containsKey(key)) return null
            params[key] = URLDecoder.decode(pair.substringAfter('=', ""), "UTF-8")
        }
        val valid = MessageDigest.isEqual(state.toByteArray(), params["state"].orEmpty().toByteArray()) &&
            (params["error"]?.isNotBlank() == true || params["code"]?.isNotBlank() == true)
        // The code remains usable if the browser disconnects before reading the completion page.
        runCatching { reply(client, valid) }
        return if (valid) params else null
    }

    private fun line(input: BufferedInputStream, limit: Int): String? {
        val bytes = ByteArrayOutputStream()
        while (bytes.size() <= limit && System.nanoTime() < deadline) {
            when (val b = input.read()) {
                -1 -> return null
                10 -> return bytes.toString("US-ASCII").removeSuffix("\r")
                else -> bytes.write(b)
            }
        }
        return null
    }

    private fun reply(client: Socket, valid: Boolean) {
        val body = if (valid) """
            <!doctype html>
            <html lang="pt-BR">
              <head>
                <meta charset="utf-8">
                <meta name="viewport" content="width=device-width, initial-scale=1">
                <meta name="color-scheme" content="dark">
                <title>Volte ao Life</title>
                <style>
                  * { box-sizing: border-box }
                  body { margin: 0; min-height: 100dvh; display: grid; place-items: center;
                         background: #161719; color: #f5f5f5; padding: 24px; font: 1rem system-ui, sans-serif }
                  main { width: min(100%, 26rem); border: 1px solid #393d44; border-radius: 22px;
                         padding: 24px; background: #202328 }
                  strong { color: #d3eb15 }
                  h1 { margin: .65rem 0; font-size: 1.65rem; line-height: 1.2 }
                  p { margin: 0 0 1.5rem; color: #c1c4cb; line-height: 1.5 }
                  a { display: block; background: #d3eb15; color: #161719; text-align: center;
                      border-radius: 14px; padding: .85rem 1rem; text-decoration: none; font-weight: 700 }
                </style>
              </head>
              <body>
                <main>
                  <strong>Life</strong>
                  <h1>Volte ao Life</h1>
                  <p>Volte ao aplicativo para concluir a conexão com o ChatGPT.</p>
                  <a href="$returnScheme://chatgpt-return">Voltar ao Life</a>
                </main>
              </body>
            </html>
        """.trimIndent() else "Esta solicitação não pertence à conexão atual do Life."
        val bytes = body.toByteArray(Charsets.UTF_8)
        client.getOutputStream().apply {
            val status = if (valid) "200 OK" else "400 Bad Request"
            write(("HTTP/1.1 $status\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${bytes.size}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'\r\nConnection: close\r\n\r\n").toByteArray(Charsets.US_ASCII))
            write(bytes)
            flush()
        }
    }
}
