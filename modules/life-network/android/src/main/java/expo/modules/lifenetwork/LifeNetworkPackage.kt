package expo.modules.lifenetwork

import android.app.Application
import android.content.Context
import com.facebook.react.modules.network.OkHttpClientProvider
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package
import java.net.Inet6Address
import java.net.InetAddress
import java.util.concurrent.TimeUnit
import okhttp3.Dns

/**
 * A home network may offer IPv6 and lose everything sent through it. Browsers try IPv4 at the same time; React Native's
 * client tries one address after another, IPv6 first and with no time limit, so every request to Google hangs until the
 * Life gives up. Here IPv4 goes first, the two kinds take turns, and an address that does not answer gives way to the next.
 */
class LifeNetworkPackage : Package {
    override fun createApplicationLifecycleListeners(context: Context): List<ApplicationLifecycleListener> = listOf(object : ApplicationLifecycleListener {
        // Before any screen or background task asks for a client.
        override fun onCreate(application: Application) = OkHttpClientProvider.setOkHttpClientFactory {
            OkHttpClientProvider.createClientBuilder(application).dns(TakingTurns).connectTimeout(CONNECT_SECONDS, TimeUnit.SECONDS).build()
        }
    })
}

/** Short enough for the second address to answer within the 25 seconds the Life waits for Google. */
private const val CONNECT_SECONDS = 6L

private object TakingTurns : Dns {
    override fun lookup(hostname: String): List<InetAddress> {
        val (newer, older) = Dns.SYSTEM.lookup(hostname).partition { it is Inet6Address }
        return (0 until maxOf(newer.size, older.size)).flatMap { listOfNotNull(older.getOrNull(it), newer.getOrNull(it)) }
    }
}
