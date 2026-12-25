// model/NNServerHints (device-run-friction): the error page's texts for a server the app could not adopt (the same as
// iOS Model/NNServerHints.swift, checked in ios/Tests/OTA) and for failed requests to a server on the local network.
import dev.nextnative.model.NNServerHints
import kotlin.system.exitProcess

fun main() {
    var failures = 0
    fun check(ok: Boolean, message: String) { if (!ok) { failures++; println("FAIL $message") } }
    // a phone app from a newer build met a `next start` still serving the previous build: MAIN named only
    // "published without withNextNative, or for another native runtime"
    val skew = NNServerHints.unadoptable("JRIyxx", "http://192.168.1.20:6308", "Q7bnew")
    check(skew == "The server at http://192.168.1.20:6308 runs deployment JRIyxx and this app Q7bnew: it could not adopt the server's. Most often the server runs an older or newer build of this app (next start keeps serving the build it started with): restart next start after next build, or rebuild the app against the server's build. Else JRIyxx was published without withNextNative, or for another native runtime.", "skew first, both ids: $skew")
    check(NNServerHints.unadoptable("development", "http://h:1", "a").contains("runs next dev"), "next dev")
    check(NNServerHints.unadoptable(null, "http://h:1", "a") == "The server at http://h:1 names no deployment (built without withNextNative?).", "no deployment named")
    check(NNServerHints.unadoptable("k", "http://h:1", "a", "k is older than the deployment this app runs") == "The server at http://h:1 runs deployment k, which this app refused: k is older than the deployment this app runs.") { "an integrity refusal names why" }
    check(NNServerHints.unadoptable("k", "http://h:1", null) == "The server at http://h:1 runs deployment k, which this app could not adopt (published without withNextNative, or for another native runtime).", "app key unknown")

    val lan = "http://192.168.1.20:6308"
    // HttpURLConnection's messages as Android 15-17 throw them
    val cleartext = NNServerHints.network("Cleartext HTTP traffic to 192.168.1.20 not permitted", lan)
    check(cleartext == "This build may not use plain HTTP to 192.168.1.20: add \"192.168.1.20\" to android.cleartextHosts in next-native.config.json and rebuild, or serve http://192.168.1.20:6308 over HTTPS.", "cleartext: $cleartext")
    check(NNServerHints.network("CLEARTEXT communication to api.example.com not permitted by network security policy", "http://api.example.com/x")?.contains("\"api.example.com\" to android.cleartextHosts") == true, "cleartext on a public host too")
    val refused = "failed to connect to /192.168.1.20 (port 6308) from /192.168.1.22 (port 40112) after 10000ms: isConnected failed: ECONNREFUSED (Connection refused)"
    check(NNServerHints.network(refused, lan) == "Nothing answers at http://192.168.1.20:6308: is the server running there (next start -H 0.0.0.0 -p 6308 after next build)? Then try again.", "refused: ${NNServerHints.network(refused, lan)}")
    check(NNServerHints.network("failed to connect to localhost/127.0.0.1 (port 5760): ECONNREFUSED (Connection refused)", "http://localhost:5760")?.startsWith("Nothing answers at http://localhost:5760") == true, "refused on loopback (adb reverse)")
    check(NNServerHints.network("failed to connect to /10.0.0.7 (port 3000) after 10000ms", "http://10.0.0.7:3000/x")?.startsWith("This device cannot reach http://10.0.0.7:3000: is it on the same Wi-Fi") == true, "timed out on a LAN host")
    check(NNServerHints.network("failed to connect to app.example.com/1.2.3.4 (port 443) after 10000ms", "https://app.example.com") == null, "a public host: the exception's text")
    check(NNServerHints.network("HTTP 500", lan) == null && NNServerHints.network(null, lan) == null && NNServerHints.network(refused, null) == null, "other errors")
    // any other connection failure: one sentence on both twins (iOS NNServerHints.connectivity, ios/Tests/OTA)
    for (m in listOf("Failed to connect to localhost/127.0.0.1:5764", "Unable to resolve host \"app.example.com\": No address associated with hostname",
            "failed to connect to app.example.com/1.2.3.4 (port 443) after 10000ms", "timeout", "Connection reset", "unexpected end of stream on http://x/..."))
        check(NNServerHints.connectivity(m) == NNServerHints.OFFLINE, "connectivity($m)")
    check(NNServerHints.connectivity("HTTP 500 (text/html): not a route payload") == null && NNServerHints.connectivity(null) == null, "connectivity: not a connection failure")
    check(NNServerHints.OFFLINE == "Could not connect to the server. The page loads again once the device is back online.", "OFFLINE: the iOS text")
    for ((h, local) in listOf("10.1.2.3" to true, "172.16.0.1" to true, "172.32.0.1" to false, "192.168.0.9" to true, "169.254.1.1" to true, "100.64.0.1" to true,
            "8.8.8.8" to false, "127.0.0.1" to false, "localhost" to false, "mac" to true, "app.example.com" to false, "[fd12::1]" to true, "[::1]" to false, "[2001:db8::1]" to false))
        check(NNServerHints.isLocalNetwork(h) == local, "isLocalNetwork($h) == $local")
    if (failures > 0) { println("ServerHintsTests: $failures failed"); exitProcess(1) }
    println("ServerHintsTests: ok")
}
