package expo.modules.lifechatgpt

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import expo.modules.kotlin.Promise

internal class LocalDictation {
    private val handler = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var request: Promise? = null
    private val timeout = Runnable { fail("Não consegui concluir o ditado. Tente uma frase mais curta.") }

    fun supported(context: Context): Boolean =
        Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(context)

    fun start(context: Context, promise: Promise) {
        if (request != null) {
            promise.reject("DICTATION_BUSY", "Já existe um ditado em andamento.", null)
            return
        }
        if (!supported(context)) {
            promise.reject("DICTATION_UNAVAILABLE", "O reconhecimento de voz local não está disponível neste aparelho.", null)
            return
        }
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            promise.reject("DICTATION_PERMISSION", "Libere o microfone na configuração inicial do Life.", null)
            return
        }
        request = promise
        try {
            val engine = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
            recognizer = engine
            engine.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) = Unit
                override fun onBeginningOfSpeech() = Unit
                override fun onRmsChanged(rmsdB: Float) = Unit
                override fun onBufferReceived(buffer: ByteArray?) = Unit
                override fun onEndOfSpeech() = Unit
                override fun onPartialResults(partialResults: Bundle?) = Unit
                override fun onEvent(eventType: Int, params: Bundle?) = Unit
                override fun onResults(results: Bundle?) {
                    if (recognizer !== engine) return
                    val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim()
                    if (text.isNullOrEmpty()) fail("Não consegui entender o áudio. Tente novamente.")
                    else settle()?.resolve(text)
                }
                override fun onError(error: Int) {
                    if (recognizer !== engine) return
                    val message = when (error) {
                        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED,
                        SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE ->
                            "O ditado local em português não está instalado ou disponível. Confira o idioma de reconhecimento de voz do Android."
                        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT ->
                            "Não consegui entender o áudio. Tente novamente."
                        else -> "O Android não conseguiu transcrever o ditado. Tente novamente."
                    }
                    fail(message)
                }
            })
            handler.postDelayed(timeout, 35_000L)
            engine.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "pt-BR")
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            })
        } catch (_: RuntimeException) {
            fail("O Android não conseguiu iniciar o ditado local.")
        }
    }

    fun finish() {
        try { recognizer?.stopListening() }
        catch (_: RuntimeException) { fail("Não consegui concluir o ditado.") }
    }

    fun cancel() { settle()?.resolve(null) }
    private fun fail(message: String) { settle()?.reject("DICTATION_FAILED", message, null) }

    private fun settle(): Promise? {
        handler.removeCallbacks(timeout)
        val reply = request
        request = null
        val engine = recognizer
        recognizer = null
        runCatching { engine?.destroy() }
        return reply
    }
}
