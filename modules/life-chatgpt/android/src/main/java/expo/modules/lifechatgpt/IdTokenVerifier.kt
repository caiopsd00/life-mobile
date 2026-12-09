package expo.modules.lifechatgpt

import android.util.Base64
import org.json.JSONObject
import java.math.BigInteger
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.RSAPublicKeySpec

internal object IdTokenVerifier {
    private fun decode(value: String) = Base64.decode(value, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    private fun asObject(value: String) = JSONObject(String(decode(value), Charsets.UTF_8))

    fun verify(token: String, keys: String, clientId: String, nonce: String?): Map<String, String> {
        require(token.length <= 32_768 && keys.length <= 262_144)
        val parts = token.split('.')
        require(parts.size == 3)
        val header = asObject(parts[0])
        require(header.optString("alg") == "RS256" && header.optString("kid").isNotEmpty())
        val all = JSONObject(keys).getJSONArray("keys")
        val jwk = (0 until all.length()).mapNotNull(all::optJSONObject).single {
            it.optString("kid") == header.getString("kid") && it.optString("kty") == "RSA" &&
                it.optString("use", "sig") == "sig" && it.optString("alg", "RS256") == "RS256"
        }
        val modulus = BigInteger(1, decode(jwk.getString("n")))
        require(modulus.bitLength() in 2048..8192)
        val publicKey = KeyFactory.getInstance("RSA").generatePublic(RSAPublicKeySpec(modulus, BigInteger(1, decode(jwk.getString("e")))))
        val signature = Signature.getInstance("SHA256withRSA")
        signature.initVerify(publicKey)
        signature.update("${parts[0]}.${parts[1]}".toByteArray(Charsets.US_ASCII))
        require(signature.verify(decode(parts[2])))

        val claims = asObject(parts[1])
        val audiences = claims.optJSONArray("aud")?.let { a -> (0 until a.length()).map { a.getString(it) } } ?: listOf(claims.getString("aud"))
        require(claims.optString("iss") == "https://auth.openai.com" && clientId in audiences)
        if (audiences.size > 1 || claims.has("azp")) require(claims.optString("azp") == clientId)
        val now = System.currentTimeMillis() / 1000
        require(claims.getLong("exp") > now && claims.optLong("nbf", now) <= now + 30 && claims.optLong("iat", now) <= now + 30)
        if (nonce != null) require(claims.optString("nonce") == nonce)
        val subject = claims.getString("sub")
        require(subject.isNotBlank() && subject.length <= 256)
        val email = if (claims.optBoolean("email_verified", false)) claims.optString("email").take(254) else ""
        return mapOf("subject" to subject, "email" to email)
    }
}
