package expo.modules.lifegooglecalendar

import android.accounts.Account
import android.accounts.AccountManager
import android.app.Activity
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.AuthorizationResult
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.common.api.Scope
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class LifeGoogleCalendarModule : Module() {
    private data class Operation(val promise: Promise, val interactive: Boolean, var email: String? = null, val scope: String = CALENDAR_SCOPE)
    private var pending: Operation? = null

    override fun definition() = ModuleDefinition {
        Name("LifeGoogleCalendar")

        AsyncFunction("connect") { promise: Promise ->
            pickAccount(CALENDAR_SCOPE, promise)
        }.runOnQueue(Queues.MAIN)

        AsyncFunction("pickProfile") { promise: Promise ->
            pickAccount(PROFILE_SCOPE, promise)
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

        OnActivityResult { _, (request, result, data) ->
            if (request != PICK_ACCOUNT && request != GRANT_ACCESS) return@OnActivityResult
            val operation = pending ?: return@OnActivityResult
            if (result != Activity.RESULT_OK) {
                finish(operation, null)
                return@OnActivityResult
            }
            if (request == PICK_ACCOUNT) {
                val email = data?.getStringExtra(AccountManager.KEY_ACCOUNT_NAME)
                if (email.isNullOrBlank()) {
                    fail(operation, "ERR_GOOGLE_ACCOUNT", "O Android não retornou a conta selecionada.")
                } else {
                    operation.email = email
                    authorize(operation)
                }
            } else {
                val activity = appContext.currentActivity
                try {
                    if (activity == null || data == null) {
                        fail(operation, "ERR_GOOGLE_AUTH", "A autorização do Google não pôde ser concluída.")
                    } else {
                        handleToken(operation, Identity.getAuthorizationClient(activity).getAuthorizationResultFromIntent(data))
                    }
                } catch (_: Exception) {
                    fail(operation, "ERR_GOOGLE_AUTH", "O Google não autorizou o acesso solicitado. Confira a conta e a configuração do Life.")
                }
            }
        }

        OnDestroy {
            pending?.let { fail(it, "ERR_GOOGLE_CLOSED", "A autorização foi interrompida. Abra o Life e tente novamente.") }
        }
    }

    private fun pickAccount(scope: String, promise: Promise) {
        val activity = appContext.currentActivity
        if (activity == null || pending != null) {
            promise.reject("ERR_GOOGLE_BUSY", "Não foi possível abrir o seletor de contas agora.", null)
            return
        }
        val operation = Operation(promise, true, scope = scope)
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

    private fun authorize(operation: Operation) {
        val activity = appContext.currentActivity
        val email = operation.email
        if (activity == null || email.isNullOrBlank()) {
            fail(operation, "ERR_GOOGLE_AUTH", "Não foi possível acessar a conta Google neste aparelho.")
            return
        }
        try {
            val request = AuthorizationRequest.builder()
                .setAccount(Account(email, "com.google"))
                .setRequestedScopes(listOf(Scope(operation.scope)))
                .setOptOutIncludingGrantedScopes(true)
                .build()
            Identity.getAuthorizationClient(activity).authorize(request)
                .addOnSuccessListener { result ->
                    if (pending !== operation) return@addOnSuccessListener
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
                .addOnFailureListener {
                    fail(operation, "ERR_GOOGLE_AUTH", "O Google não autorizou o acesso solicitado. Confira a conta, a conexão e a configuração do Life.")
                }
        } catch (_: Exception) {
            fail(operation, "ERR_GOOGLE_AUTH", "Não foi possível iniciar a autorização da agenda do Google.")
        }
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
        pending = null
        operation.promise.resolve(result)
    }

    private fun fail(operation: Operation, code: String, message: String) {
        if (pending !== operation) return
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
