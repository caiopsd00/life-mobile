package expo.modules.lifedictation

import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Speech to text on the device itself, for the Assistant's messages. */
class LifeDictationModule : Module() {
    private val dictation = LocalDictation { text, level ->
        sendEvent("onDictation", buildMap<String, Any> {
            if (text != null) put("text", text)
            if (level != null) put("level", level.toDouble())
        })
    }

    override fun definition() = ModuleDefinition {
        Name("LifeDictation")
        Events("onDictation")

        Function("supportsDictation") { appContext.reactContext?.let(dictation::supported) ?: false }
        AsyncFunction("dictate") { promise: Promise ->
            val context = appContext.reactContext
            if (context == null) promise.reject("DICTATION_UNAVAILABLE", "Abra o Life para usar o microfone.", null)
            else dictation.start(context, promise)
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("finishDictation") { -> dictation.finish() }.runOnQueue(Queues.MAIN)
        AsyncFunction("cancelDictation") { -> dictation.cancel() }.runOnQueue(Queues.MAIN)
        OnDestroy { Handler(Looper.getMainLooper()).post { dictation.cancel() } }
    }
}
