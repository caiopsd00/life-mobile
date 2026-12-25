package expo.modules.lifegooglecalendar

import android.accounts.Account
import android.accounts.AccountManager
import android.app.Activity
import android.os.Handler
import android.os.Looper
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.AuthorizationResult
import com.google.android.gms.auth.api.identity.ClearTokenRequest
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.Scope
import com.google.android.gms.tasks.Tasks
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.TimeUnit

class LifeGoogleCalendarModule : Module() {
    private data class Operation(val promise: Promise, val interactive: Boolean, var email: String? = null, val scope: String = CALENDAR_SCOPE)
    private var pending: Operation? = null
    private val main = Handler(Looper.getMainLooper())
    private var authorizationTimeout: Runnable? = null

    private fun stopAuthorizationTimeout() {
        authorizationTimeout?.let(main::removeCallbacks)
        authorizationTimeout = null
    }

    override fun definition() = ModuleDefinition {
        Name("LifeGoogleCalendar")

        AsyncFunction("connect") { promise: Promise ->
            pickAccount(promise)
        }.runOnQueue(Queues.MAIN)

        // Never opens a window: the profile is part of the consent asked for when the account is connected.
        AsyncFunction("authorizeProfile") { email: String, promise: Promise ->
            authorizeAccount(email, false, PROFILE_SCOPE, promise)
        }.runOnQueue(Queues.MAIN)

        AsyncFunction("authorize") { email: String, interactive: Boolean, promise: Promise ->
            authorizeAccount(email, interactive, CALENDAR_SCOPE, promise)
        }.runOnQueue(Queues.MAIN)

        AsyncFunction("authorizeCreate") { email: String, interactive: Boolean, promise: Promise ->
            authorizeAccount(email, interactive, EVENT_SCOPE, promise)
        }.runOnQueue(Queues.MAIN)

        AsyncFunction("authorizePeople") { email: String, source: String, interactive: Boolean, promise: Promise ->
            val scope = when (source) {
                "contacts" -> CONTACTS_SCOPE
                "directory" -> DIRECTORY_SCOPE
                else -> {
                    promise.reject("ERR_GOOGLE_SCOPE", "Tipo de contato inválido.", null)
                    return@AsyncFunction
                }
            }
            authorizeAccount(email, interactive, scope, promise)
        }.runOnQueue(Queues.MAIN)

        // Google Play services keeps giving the same token until it expires, even after Google cancels it.
        AsyncFunction("forgetToken") { token: String, promise: Promise ->
            val context = appContext.reactContext
            if (context == null) {
                promise.resolve(null)
                return@AsyncFunction
            }
            val request = ClearTokenRequest.builder().setToken(token).build()
            Tasks.withTimeout(Identity.getAuthorizationClient(context).clearToken(request), 10, TimeUnit.SECONDS)
                .addOnSuccessListener { promise.resolve(null) }
                .addOnFailureListener { error -> promise.reject("ERR_GOOGLE_AUTH", "Não foi possível renovar a autorização do Google.", error) }
        }.runOnQueue(Queues.MAIN)

        OnActivityResult { activity, (request, result, data) ->
            if (request != PICK_ACCOUNT && request != GRANT_ACCESS) return@OnActivityResult
            val operation = pending ?: return@OnActivityResult
            if (request == PICK_ACCOUNT) {
                if (result != Activity.RESULT_OK) {
                    finish(operation, null)
                    return@OnActivityResult
                }
                val email = data?.getStringExtra(AccountManager.KEY_ACCOUNT_NAME)
                if (email.isNullOrBlank()) {
                    fail(operation, "ERR_GOOGLE_ACCOUNT", "O Android não retornou a conta selecionada.")
                } else {
                    operation.email = email
                    authorize(operation, activity)
                }
            } else {
                try {
                    if (data == null) {
                        fail(operation, "ERR_GOOGLE_AUTH", "O Google não concluiu a autorização. Confira o cliente OAuth Android do pacote e do SHA-1 deste APK ou tente autorizar novamente.")
                    } else {
                        handleToken(operation, Identity.getAuthorizationClient(activity).getAuthorizationResultFromIntent(data))
                    }
                } catch (error: Exception) {
                    authorizationFailed(operation, error)
                }
            }
        }

        OnDestroy {
            pending?.let { fail(it, "ERR_GOOGLE_CLOSED", "A autorização foi interrompida. Abra o Life e tente novamente.") }
        }
    }

    private fun pickAccount(promise: Promise) {
        val activity = appContext.currentActivity
        if (activity == null || pending != null) {
            promise.reject("ERR_GOOGLE_BUSY", "Não foi possível abrir o seletor de contas agora.", null)
            return
        }
        val operation = Operation(promise, true)
        pending = operation
        try {
            val picker = AccountManager.newChooseAccountIntent(null, null, arrayOf("com.google"), null, null, null, null)
            activity.startActivityForResult(picker, PICK_ACCOUNT)
        } catch (_: Exception) {
            fail(operation, "ERR_GOOGLE_PICKER", "O Android não conseguiu abrir o seletor de contas do Google.")
        }
    }

    private fun authorizeAccount(email: String, interactive: Boolean, scope: String, promise: Promise) {
        if (pending != null) {
            promise.reject("ERR_GOOGLE_BUSY", "Já há uma autorização do Google em andamento.", null)
            return
        }
        val operation = Operation(promise, interactive, email, scope)
        pending = operation
        authorize(operation)
    }

    private fun authorize(operation: Operation, activity: Activity? = appContext.currentActivity) {
        val email = operation.email
        if (activity == null || email.isNullOrBlank()) {
            fail(operation, "ERR_GOOGLE_AUTH", "Não foi possível acessar a conta Google neste aparelho.")
            return
        }
        try {
            // Connecting an account asks for its photo in the same window; the agenda works even without it.
            val withProfile = operation.interactive && operation.scope == CALENDAR_SCOPE
            val scopes = listOfNotNull(operation.scope, PROFILE_SCOPE.takeIf { withProfile })
            val request = AuthorizationRequest.builder()
                .setAccount(Account(email, "com.google"))
                .setRequestedScopes(scopes.map(::Scope))
                .setOptOutIncludingGrantedScopes(true)
                .build()
            authorizationTimeout = Runnable {
                fail(operation, "ERR_GOOGLE_TIMEOUT", "O Google demorou para responder. Confira a internet e tente novamente.")
            }.also { main.postDelayed(it, 25_000) }
            Identity.getAuthorizationClient(activity).authorize(request)
                .addOnSuccessListener { result ->
                    if (pending !== operation) return@addOnSuccessListener
                    stopAuthorizationTimeout()
                    if (!result.hasResolution()) {
                        handleToken(operation, result)
                    } else if (!operation.interactive) {
                        fail(operation, "ERR_GOOGLE_CONSENT", "Autorize novamente esta conta do Google no Life.")
                    } else {
                        val intent = result.pendingIntent
                        if (intent == null) {
                            fail(operation, "ERR_GOOGLE_AUTH", "O Google não retornou a janela de autorização.")
                        } else {
                            try {
                                activity.startIntentSenderForResult(intent.intentSender, GRANT_ACCESS, null, 0, 0, 0)
                            } catch (_: Exception) {
                                fail(operation, "ERR_GOOGLE_AUTH", "Não foi possível abrir a janela de autorização do Google.")
                            }
                        }
                    }
                }
                .addOnFailureListener { error -> authorizationFailed(operation, error) }
        } catch (error: Exception) {
            authorizationFailed(operation, error)
        }
    }

    private fun authorizationFailed(operation: Operation, error: Exception) {
        val status = (error as? ApiException)?.statusCode
        val message = when (status) {
            CommonStatusCodes.DEVELOPER_ERROR ->
                "O Google não reconheceu este APK. Cadastre o pacote e o SHA-1 da assinatura no cliente OAuth Android do Life."
            CommonStatusCodes.NETWORK_ERROR, CommonStatusCodes.TIMEOUT ->
                "O Google não respondeu à autorização. Confira a internet e tente novamente."
            CommonStatusCodes.CANCELED ->
                "A autorização do Google foi cancelada. Tente novamente e confirme o acesso solicitado."
            null -> "Não foi possível autorizar a conta Google. Tente novamente."
            else -> "O Google recusou a autorização (código $status). Confira o cliente OAuth Android e o acesso da conta no Google Cloud."
        }
        fail(operation, "ERR_GOOGLE_AUTH", message)
    }

    private fun handleToken(operation: Operation, result: AuthorizationResult) {
        val token = result.accessToken
        val email = operation.email
        val granted = operation.scope in result.grantedScopes ||
            (operation.scope == PROFILE_SCOPE && "profile" in result.grantedScopes)
        if (token.isNullOrBlank() || email.isNullOrBlank() || !granted) {
            fail(operation, "ERR_GOOGLE_CONSENT", "Confirme a permissão solicitada do Google para continuar.")
        } else {
            finish(operation, mapOf("email" to email, "accessToken" to token))
        }
    }

    private fun finish(operation: Operation, result: Map<String, String>?) {
        if (pending !== operation) return
        stopAuthorizationTimeout()
        pending = null
        operation.promise.resolve(result)
    }

    private fun fail(operation: Operation, code: String, message: String) {
        if (pending !== operation) return
        stopAuthorizationTimeout()
        pending = null
        operation.promise.reject(code, message, null)
    }

    companion object {
        private const val CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.readonly"
        private const val EVENT_SCOPE = "https://www.googleapis.com/auth/calendar.events"
        private const val PROFILE_SCOPE = "https://www.googleapis.com/auth/userinfo.profile"
        private const val CONTACTS_SCOPE = "https://www.googleapis.com/auth/contacts.readonly"
        private const val DIRECTORY_SCOPE = "https://www.googleapis.com/auth/directory.readonly"
        private const val PICK_ACCOUNT = 4631
        private const val GRANT_ACCESS = 4632
    }
}
