package expo.modules.lifedictation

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

/** Reports what the recognizer has heard so far and how loud the voice is (0 to 1), while the user speaks. */
internal typealias DictationUpdate = (text: String?, level: Float?) -> Unit

internal class LocalDictation(private val update: DictationUpdate) {
    private val handler = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var request: Promise? = null
    // The last partial result: kept if the final one comes back empty after the user stops.
    private var heard: String? = null
    private var lastLevelAt = 0L
    // At the limit, what was already heard is still the user's words.
    private val timeout = Runnable {
        val partial = heard
        if (partial.isNullOrEmpty()) fail("Não consegui concluir o ditado. Tente uma frase mais curta.")
        else settle()?.resolve(partial)
    }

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
        heard = null
        try {
            val engine = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
            recognizer = engine
            engine.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) = Unit
                override fun onBeginningOfSpeech() = Unit
                override fun onRmsChanged(rmsdB: Float) {
                    if (recognizer !== engine) return
                    val now = android.os.SystemClock.elapsedRealtime()
                    if (now - lastLevelAt < 90) return
                    lastLevelAt = now
                    // RMS dB arrives roughly between -2 (silence) and 10 (loud speech).
                    update(null, ((rmsdB + 2f) / 12f).coerceIn(0f, 1f))
                }
                override fun onBufferReceived(buffer: ByteArray?) = Unit
                override fun onEndOfSpeech() = Unit
                override fun onPartialResults(partialResults: Bundle?) {
                    if (recognizer !== engine) return
                    val text = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim()
                    if (!text.isNullOrEmpty()) {
                        heard = text
                        update(text, null)
                    }
                }
                override fun onEvent(eventType: Int, params: Bundle?) = Unit
                override fun onResults(results: Bundle?) {
                    if (recognizer !== engine) return
                    val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim()
                        ?.takeIf { it.isNotEmpty() } ?: heard
                    if (text.isNullOrEmpty()) fail("Não ouvi nada. Fale perto do microfone e tente de novo.")
                    else settle()?.resolve(text)
                }
                override fun onError(error: Int) {
                    if (recognizer !== engine) return
                    val message = when (error) {
                        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED,
                        SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE ->
                            "O ditado local em português não está instalado ou disponível. Confira o idioma de reconhecimento de voz do Android."
                        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT ->
                            "Não ouvi nada. Fale perto do microfone e tente de novo."
                        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "O microfone está em uso por outro app. Tente de novo em instantes."
                        SpeechRecognizer.ERROR_AUDIO -> "Não consegui usar o microfone. Confira se outro app está gravando."
                        else -> "O Android não conseguiu transcrever o ditado. Tente novamente."
                    }
                    // What was heard before an error is still the user's words.
                    val partial = heard
                    if (!partial.isNullOrEmpty() && error != SpeechRecognizer.ERROR_RECOGNIZER_BUSY) settle()?.resolve(partial)
                    else fail(message)
                }
            })
            handler.postDelayed(timeout, 60_000L)
            engine.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, "pt-BR")
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                // Allow short pauses to think without ending the dictation.
                putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2_500L)
                putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 2_000L)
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
        heard = null
        val engine = recognizer
        recognizer = null
        runCatching { engine?.destroy() }
        return reply
    }
}
