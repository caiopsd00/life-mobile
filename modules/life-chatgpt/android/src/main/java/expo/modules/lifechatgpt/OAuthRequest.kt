package expo.modules.lifechatgpt

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.URL
import javax.net.ssl.HttpsURLConnection

internal data class OAuthResponse(val status: Int, val body: String)

internal fun requestOAuth(
    path: String,
    form: String?,
    open: (URL) -> HttpsURLConnection = { it.openConnection() as HttpsURLConnection },
): OAuthResponse {
    val validPath = if (form == null) path == "/.well-known/openid-configuration" || path == "/.well-known/jwks.json"
    else path == "/api/accounts/oauth/token"
    require(validPath) { "Endpoint de autorização inesperado." }

    val connection = open(URL("https://auth.openai.com$path"))
    try {
        connection.instanceFollowRedirects = false
        connection.useCaches = false
        connection.connectTimeout = 6_000
        connection.readTimeout = 6_000
        connection.setRequestProperty("Accept", "application/json")
        if (form != null) {
            connection.requestMethod = "POST"
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
            val bytes = form.toByteArray(Charsets.UTF_8)
            connection.setFixedLengthStreamingMode(bytes.size)
            connection.outputStream.use { it.write(bytes) }
        }
        val status = connection.responseCode
        val stream = if (status in 200..299) connection.inputStream else connection.errorStream
        val data = ByteArrayOutputStream()
        stream?.use { input ->
            val buffer = ByteArray(8_192)
            while (true) {
                val count = input.read(buffer)
                if (count == -1) break
                if (data.size() + count > 524_288) throw IOException("Resposta OAuth excedeu o limite.")
                data.write(buffer, 0, count)
            }
        }
        return OAuthResponse(status, data.toString("UTF-8"))
    } finally {
        connection.disconnect()
    }
}
