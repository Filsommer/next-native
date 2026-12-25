// The runtime's cookie jar (model/NNCookies.kt) against what RFC 6265 / 6265bis and browsers do: the Cookie header
// (`name=value; …`, not java.net's RFC 2965 one that sent Rallly's sign-in back to its login page), host-only and Domain
// cookies, paths (a Path that is not a prefix of the response's path: ART's java.net refused it), Secure, HttpOnly and
// `document.cookie`, names and values as given, dates, and the file that keeps the cookies with an expiry across launches.
// The jar is the runtime's own, so these vectors do not depend on the VM's java.net; run.sh runs them on the JVM and
// art.sh on the emulator's ART.
import dev.nextnative.model.* // (the pre-fix adapter adds extensions: fix/vectors/PreFixAdapter.kt)
import java.io.File
import java.net.URI
import kotlin.system.exitProcess

private val failures = ArrayList<String>()
private var checks = 0
private fun check(ok: Boolean, message: () -> String) { checks++; if (!ok) failures.add(message()) }
private fun eq(actual: Any?, expected: Any?, what: String) = check(actual == expected) { "$what: expected <$expected>, got <$actual>" }

fun main() {
    val root = File(System.getProperty("java.io.tmpdir") ?: "/data/local/tmp", "nn-cookies-${System.nanoTime()}").apply { mkdirs() }
    var clock = 1_800_000_000_000L
    fun jar(file: File? = null) = NNCookieJar(file) { clock }
    fun set(j: NNCookieJar, url: String, vararg cookies: String) = j.put(URI(url), cookies.toList())
    fun hdr(j: NNCookieJar, url: String, script: Boolean = false) = j.header(URI(url), script)
    fun sorted(s: String?) = s?.split("; ")?.sorted()?.joinToString("; ")
    val site = "http://localhost:4380"

    // 1. better-auth's sign-in response (Rallly): Max-Age without Expires, HttpOnly, SameSite; a locale cookie
    val m = jar()
    set(m, "$site/api/better-auth/sign-in/email-otp",
        "better-auth.session_token=tok.sig%2B%3D; Max-Age=604800; Path=/; HttpOnly; SameSite=Lax",
        "better-auth.session_data=eyJzZXNzaW9uIjp7fX0; Max-Age=300; Path=/; HttpOnly; SameSite=Lax",
        "better-auth.last_used_login_method=email-otp; Max-Age=31536000; Path=/; SameSite=Lax")
    set(m, "$site/login", "rallly_locale=en; Path=/")
    eq(sorted(hdr(m, "$site/?_rsc")), "better-auth.last_used_login_method=email-otp; better-auth.session_data=eyJzZXNzaW9uIjp7fX0; " +
        "better-auth.session_token=tok.sig%2B%3D; rallly_locale=en", "the Cookie header after sign-in")
    eq(sorted(hdr(m, "$site/", script = true)), "better-auth.last_used_login_method=email-otp; rallly_locale=en", "document.cookie (no HttpOnly)")
    eq(m.all().firstOrNull { it.name == "better-auth.session_token" }?.sameSite, "lax", "SameSite kept")

    // 2. paths (§5.1.4, longer first), the default path, a Path that is not a prefix of the response's path
    val p = jar()
    set(p, "$site/", "a=1; Path=/")
    set(p, "$site/", "b=2; Path=/polls")
    set(p, "$site/settings/profile", "d=4") // default path: /settings (java.net: /settings/)
    eq(NNCookies.defaultPath("/settings/profile"), "/settings", "default-path")
    eq(NNCookies.defaultPath("/login"), "/", "default-path of a top path")
    eq(NNCookies.defaultPath(""), "/", "default-path of an empty path")
    eq(hdr(p, "$site/polls/abc"), "b=2; a=1", "/polls/abc")
    eq(hdr(p, "$site/polls"), "b=2; a=1", "/polls")
    eq(hdr(p, "$site/pollsx"), "a=1", "/pollsx (no path-match of /polls)")
    eq(hdr(p, "$site/settings/general"), "d=4; a=1", "/settings/general (default path)")
    eq(hdr(p, "$site/settings"), "d=4; a=1", "/settings")
    eq(hdr(jar(), "$site/"), null, "no cookies: no header")
    // skeptic 1's /sk1: POST /api/sk1/cookies sets a cookie for a sibling path (ART's CookieManager.put dropped it)
    val sk = jar()
    set(sk, "$site/api/sk1/cookies", "sk1_scoped=yes; Path=/api/sk1/scoped", "sk1_root=1; Path=/")
    eq(hdr(sk, "$site/api/sk1/scoped"), "sk1_scoped=yes; sk1_root=1", "a Path that is not a prefix of the response's path")
    eq(hdr(sk, "$site/api/sk1/cookies"), "sk1_root=1", "... not sent outside its path")
    set(sk, "$site/api/sk1/cookies", "sk1_scoped=; Path=/api/sk1/scoped; Max-Age=0")
    eq(hdr(sk, "$site/api/sk1/scoped"), "sk1_root=1", "... and its deletion")
    // equal path lengths: older first
    val o = jar()
    set(o, "$site/", "z=1; Path=/")
    clock += 1
    set(o, "$site/", "y=2; Path=/")
    eq(hdr(o, "$site/"), "z=1; y=2", "equal paths: the older first")
    set(o, "$site/", "z=3; Path=/")
    eq(hdr(o, "$site/"), "z=3; y=2", "a replaced cookie keeps its creation time")

    // B. domains (§5.1.3, §5.3 steps 4-6): host-only cookies, Domain attributes the response's host domain-matches
    jar().let { j ->
        set(j, "http://example.com/", "v0=1; Path=/", "v1=1; Max-Age=600; Path=/")
        eq(hdr(j, "http://evilexample.com/"), null, "B1 host-only cookies of example.com, to evilexample.com")
        eq(hdr(j, "http://www.example.com/"), null, "B2 ... to www.example.com")
        eq(sorted(hdr(j, "http://EXAMPLE.com./")), "v0=1; v1=1", "... to EXAMPLE.com. (case, trailing dot)")
    }
    jar().let { j ->
        set(j, "http://app.example.com/", "v0=1; Path=/", "v1=1; Max-Age=600; Path=/")
        eq(hdr(j, "http://xapp.example.com/"), null, "B3 host-only cookies of app.example.com, to xapp.example.com")
        eq(hdr(j, "http://sub.app.example.com/"), null, "B4 ... to sub.app.example.com")
        eq(hdr(j, "http://example.com/"), null, "... to example.com")
    }
    jar().let { j ->
        set(j, "http://app.example.com/", "d0=1; Domain=example.com; Path=/", "d1=1; Domain=.Example.COM; Max-Age=600; Path=/")
        eq(sorted(hdr(j, "http://a.b.example.com/")), "d0=1; d1=1", "B5 Domain=example.com cookies, to a.b.example.com")
        eq(sorted(hdr(j, "http://example.com/")), "d0=1; d1=1", "B6 ... to example.com")
        eq(hdr(j, "http://notexample.com/"), null, "... not to notexample.com")
        eq(j.all().map { it.hostOnly }.distinct(), listOf(false), "... Domain cookies")
    }
    jar().let { j ->
        set(j, "http://app.example.com/", "f0=1; Domain=other.com; Path=/", "f1=1; Domain=other.com; Max-Age=600; Path=/",
            "f2=1; Domain=sub.app.example.com; Path=/", "f3=1; Domain=com; Path=/", "f4=1; Domain=xample.com; Path=/")
        eq(hdr(j, "http://other.com/"), null, "B7 app.example.com sets Domain=other.com: refused")
        eq(j.all().size, 0, "... and Domain=sub.app.example.com, Domain=com, Domain=xample.com")
    }
    jar().let { j ->
        set(j, "http://api.thirdparty.net/v1", "session=planted; Domain=example.com; Path=/", "session1=planted; Domain=example.com; Max-Age=86400; Path=/")
        eq(hdr(j, "http://app.example.com/"), null, "B8 api.thirdparty.net sets Domain=example.com: refused")
        set(j, "http://app.example.com/", "session=mine; Path=/")
        set(j, "http://api.thirdparty.net/v1", "session=planted; Domain=app.example.com; Path=/")
        eq(hdr(j, "http://app.example.com/"), "session=mine", "... nor replaces the app's own")
    }
    jar().let { j ->
        set(j, "http://10.0.2.2:4380/", "ip0=1; Path=/", "ip1=1; Max-Age=600; Path=/", "ip2=1; Domain=0.2.2; Path=/")
        eq(hdr(j, "http://110.0.2.2/"), null, "B9 cookies of 10.0.2.2, to 110.0.2.2")
        eq(sorted(hdr(j, "http://10.0.2.2:9/")), "ip0=1; ip1=1", "... to 10.0.2.2 (Domain=0.2.2 refused: an IP address)")
        set(j, "http://10.0.2.2/", "ip3=1; Domain=10.0.2.2; Path=/")
        eq(hdr(j, "http://10.0.2.2/")?.contains("ip3=1"), true, "... Domain equal to the IP address")
        eq(j.all().firstOrNull { it.name == "ip3" }?.hostOnly, true, "... is a host-only cookie (Chromium, Firefox)")
        set(j, "http://10.0.2.2/", "ip3=2; Path=/")
        eq(sorted(hdr(j, "http://10.0.2.2/")), "ip0=1; ip1=1; ip3=2", "... which a cookie without Domain replaces")
    }
    jar().let { j ->
        set(j, "http://localhost:4380/", "l0=1; Path=/", "l1=1; Domain=localhost; Path=/")
        eq(hdr(j, "http://localhost:9999/"), "l0=1; l1=1", "B10 ports share cookies; Domain=localhost from localhost: host-only")
        eq(hdr(j, "http://app.localhost/"), null, "... not sent to app.localhost")
        set(j, "http://app.localhost/", "l2=1; Domain=localhost; Path=/")
        eq(hdr(j, "http://localhost/"), "l0=1; l1=1", "... Domain=localhost from app.localhost: refused (a single label)")
    }
    // PS. public suffixes (§5.3 step 5; NNCookies.isPublicSuffix, ICANN and private rules): a server under
    // one never sets a cookie for all of it (as iOS's store, which has the whole list, refuses it); a domain the list does
    // not have is an ordinary parent domain (contrarian-review-merge sec/cookies: track 6's hand list also refused
    // railway.app and localhost.localdomain, which are not public suffixes; iOS keeps those)
    jar().let { j ->
        set(j, "https://evil.co.uk/", "ps0=1; Domain=co.uk; Path=/")
        set(j, "https://evil.vercel.app/", "ps1=1; Domain=vercel.app; Path=/")
        set(j, "https://a.up.railway.app/", "ps2=1; Domain=up.railway.app; Path=/")
        set(j, "https://shop.com.br/", "ps3=1; Domain=COM.BR.; Path=/", "ps4=1; Domain=.com.br; Path=/")
        eq(hdr(j, "https://bank.co.uk/"), null, "PS1 evil.co.uk sets Domain=co.uk: refused")
        eq(hdr(j, "https://myapp.vercel.app/"), null, "PS2 evil.vercel.app sets Domain=vercel.app: refused")
        eq(hdr(j, "https://b.up.railway.app/"), null, "PS3 Domain=up.railway.app: refused")
        eq(hdr(j, "https://other.com.br/"), null, "PS4 Domain=COM.BR. / .com.br: refused")
        eq(j.all().size, 0, "... none stored")
        set(j, "https://vercel.app/", "self=1; Domain=vercel.app; Path=/")
        eq(hdr(j, "https://vercel.app/"), "self=1", "PS5 Domain=vercel.app from vercel.app itself: host-only (§5.3 step 5)")
        eq(hdr(j, "https://x.vercel.app/"), null, "... not sent to x.vercel.app")
    }
    jar().let { j ->
        set(j, "https://x.railway.app/", "r=1; Domain=railway.app; Path=/")
        set(j, "https://a.example.amazonaws.com/", "e=1; Domain=example.amazonaws.com; Path=/")
        set(j, "https://a.localhost.localdomain/", "l=1; Domain=localhost.localdomain; Path=/")
        set(j, "https://www.myapp.co.uk/", "m=1; Domain=myapp.co.uk; Path=/")
        eq(hdr(j, "https://y.railway.app/"), "r=1", "PS6 Domain=railway.app (not on the PSL: only up.railway.app is): kept, as iOS")
        eq(hdr(j, "https://b.example.amazonaws.com/"), "e=1", "PS7 Domain=example.amazonaws.com: kept")
        eq(hdr(j, "https://b.localhost.localdomain/"), "l=1", "PS8 Domain=localhost.localdomain (not on the PSL): kept, as iOS")
        eq(hdr(j, "https://api.myapp.co.uk/"), "m=1", "PS9 Domain=myapp.co.uk: kept")
    }
    eq(listOf("co.uk", "com.au", "co.jp", "ne.jp", "com.br", "vercel.app", "github.io", "supabase.co", "com").all { NNCookies.isPublicSuffix(it) }, true,
        "isPublicSuffix: co.uk, com.au, co.jp, ne.jp, com.br, vercel.app, github.io, supabase.co, com")
    eq(listOf("railway.app", "amazonaws.com", "localhost.localdomain", "example.co.uk", "co.example", "org.de").none { NNCookies.isPublicSuffix(it) }, true,
        "isPublicSuffix: not railway.app, amazonaws.com, localhost.localdomain, example.co.uk, co.example, org.de")

    // C. Secure (6265bis §5.7 steps 14, 16) and the cookie prefixes
    jar().let { j ->
        set(j, "http://example.com/", "s=1; Path=/; Secure")
        eq(hdr(j, "https://example.com/"), null, "C1 an http:// response sets a Secure cookie: refused")
    }
    jar().let { j ->
        set(j, "https://example.com/", "s=good; Path=/; Secure; HttpOnly")
        set(j, "http://example.com/", "s=bad; Path=/")
        eq(hdr(j, "https://example.com/"), "s=good", "C2 an http:// response does not overwrite a Secure cookie")
        set(j, "http://example.com/", "s=bad; Path=/sub")
        eq(hdr(j, "https://example.com/sub"), "s=good", "... nor shadow it on a sub-path")
        eq(hdr(j, "http://example.com/"), null, "... Secure cookies only over HTTPS")
        set(j, "https://example.com/", "t=1; Path=/")
        eq(hdr(j, "http://example.com/"), "t=1", "a cookie set over HTTPS without Secure goes over HTTP too")
    }
    jar().let { j ->
        // step 16's path test is not symmetric (6265bis's note: a Secure `a` at /login; a plain one may be set at / or
        // /foo, not at /login or below; Chrome and iOS's store the same: contrarian-review-merge sec/cookies)
        set(j, "https://example.com/login", "a=good; Path=/login; Secure")
        set(j, "http://example.com/", "a=up; Path=/", "a=foo; Path=/foo", "a=at; Path=/login", "a=below; Path=/login/x")
        eq(hdr(j, "https://example.com/login/x"), "a=good; a=up", "C3 a plain cookie above a Secure one's path: kept; at or below it: refused")
        eq(hdr(j, "http://example.com/foo"), "a=foo; a=up", "... and beside it")
    }
    // L. Chrome: http://localhost, *.localhost, 127.0.0.0/8 and [::1] are secure for cookies (corpus-navigation; the
    // cookie vectors' L cases, Chromium 45/45)
    jar().let { j ->
        set(j, "http://localhost:4380/", "ls=1; Path=/; Secure; HttpOnly")
        eq(hdr(j, "http://localhost:4380/echo"), "ls=1", "L1 a Secure cookie from http://localhost: kept and sent")
        set(j, "http://localhost:4380/", "ls=; Path=/; Max-Age=0; Secure; HttpOnly")
        eq(hdr(j, "http://localhost:4380/echo"), null, "L5 ... and its deletion")
        set(j, "http://127.0.0.1:4380/", "ls=1; Path=/; Secure")
        eq(hdr(j, "http://127.0.0.1:4380/echo"), "ls=1", "L2 ... from http://127.0.0.1")
        set(j, "http://app.localhost/", "ls=1; Path=/; Secure")
        eq(hdr(j, "http://app.localhost/echo"), "ls=1", "L3 ... from http://app.localhost")
        j.setFromScript(URI("http://localhost:4380/"), "lj=1; Secure; path=/")
        eq(hdr(j, "http://localhost:4380/"), "lj=1", "L4 an http://localhost page's script sets a Secure cookie")
        set(j, "http://localhost:4380/", "__Host-l=1; Path=/; Secure")
        eq(hdr(j, "http://localhost:4380/x")?.contains("__Host-l=1"), true, "L6 a __Host- cookie from http://localhost")
        set(j, "http://10.0.2.2:4380/", "e=1; Path=/; Secure")
        eq(hdr(j, "http://10.0.2.2:4380/"), null, "... not from http://10.0.2.2 (the emulator's host: not trustworthy)")
        eq(NNCookies.isSecure(URI("http://[::1]:3000/")), true, "... [::1] is")
        eq(NNCookies.isSecure(URI("http://localhost.example.com/")), false, "... localhost.example.com is not")
    }
    jar().let { j ->
        set(j, "https://example.com/a", "__Secure-a=1; Secure; Path=/", "__Secure-b=1; Path=/", "__secure-c=1; Path=/",
            "__Host-d=1; Secure; Path=/", "__Host-e=1; Secure; Path=/a", "__Host-f=1; Secure; Path=/; Domain=example.com", "__Host-g=1; Path=/")
        eq(sorted(hdr(j, "https://example.com/a")), "__Host-d=1; __Secure-a=1", "the __Secure- and __Host- prefixes")
        set(j, "https://example.com/", "__Host-h=1; Secure", "__Host-i=1; Secure; Path=/; Domain=example.com")
        eq(sorted(hdr(j, "https://example.com/")), "__Host-d=1; __Secure-a=1", "__Host- needs an explicit Path=/ (not the default path) and no Domain")
    }
    jar().let { j ->
        set(j, "https://localhost/", "__Host-l=1; Secure; Path=/; Domain=localhost")
        eq(hdr(j, "https://localhost/"), null, "... not even Domain=localhost from localhost (Chromium: no Domain attribute at all)")
    }

    // D. HttpOnly and document.cookie (§5.3 step 10, 6265bis §5.7 step 23): names are case-sensitive
    jar().let { j ->
        set(j, "$site/api/sign-in", "better-auth.session_token=real; Max-Age=604800; Path=/; HttpOnly; SameSite=Lax")
        j.setFromScript(URI("$site/"), "Better-Auth.Session_Token=x; path=/")
        eq(sorted(hdr(j, "$site/")), "Better-Auth.Session_Token=x; better-auth.session_token=real", "D1 a script's other-case name is another cookie")
        j.setFromScript(URI("$site/"), "better-auth.session_token=forged; path=/")
        j.setFromScript(URI("$site/"), "better-auth.session_token=forged")
        eq(sorted(hdr(j, "$site/")), "Better-Auth.Session_Token=x; better-auth.session_token=real", "D2 a script does not replace an HttpOnly cookie")
    }
    jar().let { j ->
        set(j, "$site/api/sign-in", "sid=real; Max-Age=604800; Path=/; HttpOnly")
        j.setFromScript(URI("$site/"), "SID=; max-age=0; path=/")
        j.setFromScript(URI("$site/"), "sid=; max-age=0; path=/")
        eq(hdr(j, "$site/"), "sid=real", "D3 a script deletes neither SID nor the HttpOnly sid")
        j.setFromScript(URI("$site/"), "evil=1; HttpOnly")
        eq(hdr(j, "$site/"), "sid=real", "a script cannot set an HttpOnly cookie")
    }
    jar().let { j ->
        set(j, "$site/", "sid=real; Path=/; HttpOnly")
        j.setFromScript(URI("$site/"), "sid=x; path=/other")
        eq(hdr(j, "$site/other"), "sid=x; sid=real", "D4 a script's cookie of an HttpOnly one's name on another path (6265bis, Chromium)")
        eq(hdr(j, "$site/", script = true), null, "D5 document.cookie hides HttpOnly")
    }
    jar().let { j ->
        j.setFromScript(URI("$site/"), "x=1; Domain=other.com; path=/")
        eq(hdr(j, "http://other.com/"), null, "D6 document.cookie sets Domain=other.com: refused")
        j.setFromScript(URI("$site/"), "sidebar_state=true; max-age=604800")
        eq(hdr(j, "$site/polls", script = true), "sidebar_state=true", "a script's cookie: path / of the page's origin")
        j.setFromScript(URI("$site/"), "sidebar_state=; max-age=0")
        eq(hdr(j, "$site/", script = true), null, "... deleted by Max-Age=0")
        j.setFromScript(URI("http://example.com/"), "sec=1; Secure; path=/")
        eq(hdr(j, "https://example.com/"), null, "D8 an http:// page's script cannot set a Secure cookie")
        j.setFromScript(URI("$site/"), "pref=a,b; max-age=600")
        eq(hdr(j, "$site/", script = true), "pref=a,b", "D9 a script's cookie whose value has a comma")
        j.setFromScript(URI("http://app.example.com/"), "dd=1; Domain=example.com; path=/")
        eq(hdr(j, "http://www.example.com/"), "dd=1", "D10 a script's cookie for a parent domain of its page")
    }

    // E. names and values as given (§5.2)
    jar().let { j ->
        set(j, "$site/", "a=1; Path=/", "A=2; Path=/")
        eq(sorted(hdr(j, "$site/")), "A=2; a=1", "E1 a and A are two cookies")
    }
    jar().let { j ->
        set(j, "$site/", "pref=a,b; Max-Age=600; Path=/")
        eq(hdr(j, "$site/"), "pref=a,b", "E2 a Max-Age cookie whose value has a comma")
    }
    jar().let { j ->
        set(j, "$site/", "q=\"x\"; Max-Age=600; Path=/", "sp = a b ; Path=/")
        eq(hdr(j, "$site/"), "q=\"x\"; sp=a b", "E3 a quoted value keeps its quotes; spaces around name and value go")
    }
    jar().let { j ->
        set(j, "$site/x/y", "b=2; Path=")
        eq(hdr(j, "$site/z"), null, "E4 an empty Path is the default path (/x): not sent to /z")
        eq(hdr(j, "$site/x"), "b=2", "... sent to /x")
        set(j, "$site/x/y", "c=3; Path=relative", "e=5; Path=/e; Path=")
        eq(sorted(hdr(j, "$site/x/q")), "b=2; c=3; e=5", "... a relative Path too; the last Path wins")
    }
    jar().let { j ->
        set(j, "$site/", "novalue")
        eq(hdr(j, "$site/"), "novalue", "a nameless cookie (6265bis)")
        set(j, "$site/", "=v2", "=", "bad=a\u0001b", "ok=1; Max-Age=1x", "big=${"x".repeat(4094)}", "big2=${"x".repeat(4092)}")
        eq(j.all().map { it.name to it.value.length }.sortedBy { it.first }, listOf("" to 2, "big2" to 4092, "ok" to 1),
            "... replaced by another; control characters, an invalid Max-Age ignored, name + value at most 4096 bytes")
        check(j.all().firstOrNull { it.name == "ok" }?.expiry == Long.MAX_VALUE) { "an invalid Max-Age made a persistent cookie" }
    }
    jar().let { j ->
        set(j, "$site/", "e=1; Max-Age=60; Max-Age=600; Path=/", "f=1; Max-Age=600; Expires=Thu, 01 Jan 1970 00:00:01 GMT; Path=/",
            "g=1; Expires=Thu, 01 Jan 1970 00:00:01 GMT; Max-Age=600; Path=/", "h=1; Max-Age=99999999999999999999; Path=/", "i=1; Domain=; Path=/")
        val e = j.all().associateBy { it.name }
        eq(e["e"]?.expiry, clock + 600_000, "the last Max-Age wins")
        eq(e["f"]?.expiry, clock + 600_000, "Max-Age wins over Expires (§5.3 step 3), either order")
        eq(e["g"]?.expiry, clock + 600_000, "... ")
        eq(e["h"]?.expiry, clock + NNCookies.MAX_AGE_S * 1000, "an expiry at most 400 days away")
        eq(e["i"]?.hostOnly, true, "an empty Domain is ignored: host-only")
        set(j, "$site/", "f=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/", "g=; Max-Age=-1; Path=/")
        eq(j.all().map { it.name }.sorted(), listOf("e", "h", "i"), "deletion by a past Expires and a negative Max-Age")
    }

    // dates (§5.1.1)
    eq(NNCookies.parseDate("Wed, 01 Jan 2031 00:00:00 GMT"), 1924992000000L, "IMF-fixdate")
    eq(NNCookies.parseDate("Wednesday, 01-Jan-31 00:00:00 GMT"), 1924992000000L, "RFC 850 (2-digit year)")
    eq(NNCookies.parseDate("Wed Jan  1 00:00:00 2031"), 1924992000000L, "asctime")
    eq(NNCookies.parseDate("Thu, 01 Jan 1970 00:00:01 GMT"), 1000L, "1970")
    eq(NNCookies.parseDate("01 jan 69 12:30:15"), 3124269015000L, "a year 69 is 2069")
    eq(NNCookies.parseDate("01 jan 70 12:30:15"), 45015000L, "a year 70 is 1970")
    eq(NNCookies.parseDate("Sat, 29 Feb 2032 23:59:59 GMT"), 1961711999000L, "a leap day")
    eq(NNCookies.parseDate("Sun, 30 Feb 2031 00:00:00 GMT"), null, "Feb 30")
    eq(NNCookies.parseDate("Wed, 01 Jan 1600 00:00:00 GMT"), null, "before 1601")
    eq(NNCookies.parseDate("Wed, 01 Jan 2031 24:00:00 GMT"), null, "hour 24")
    eq(NNCookies.parseDate("Wed, 01 Jan 2031"), null, "no time")
    eq(NNCookies.parseDate("tomorrow"), null, "not a date")

    // F. across launches: a new jar over the same file has the cookies with an expiry, not the session ones
    val file = File(root, "nn-cookies.json")
    val a = jar(file)
    set(a, "$site/api/x", "keep=1; Max-Age=3600; Path=/; HttpOnly; SameSite=Strict", "session=2; Path=/",
        "until=3; Expires=Wed, 01 Jan 2031 00:00:00 GMT; Path=/", "gone=4; Max-Age=60; Path=/")
    set(a, "http://app.example.com/", "dom=5; Domain=example.com; Max-Age=3600; Path=/p")
    set(a, "$site/api/x", "gone=; Max-Age=0; Path=/")
    clock += 1_000_000 // 1000 s later
    val b = jar(file)
    eq(sorted(hdr(b, "$site/")), "keep=1; until=3", "the cookies after a relaunch")
    eq(hdr(b, "$site/", script = true), "until=3", "HttpOnly kept across launches")
    eq(b.all().firstOrNull { it.name == "keep" }?.sameSite, "strict", "SameSite kept across launches")
    eq(hdr(b, "http://www.example.com/p/q"), "dom=5", "a Domain cookie across launches (its domain and path)")
    eq(hdr(b, "http://evilexample.com/p"), null, "... still not sent to another site")
    clock += 3_000_000 // past keep's hour
    eq(hdr(jar(file), "$site/"), "until=3", "an expired cookie after a relaunch")
    val c = jar(file)
    set(c, "$site/api/x", "until=; Max-Age=0; Path=/")
    eq(hdr(jar(file), "$site/"), null, "deleted cookies after a relaunch")
    eq(hdr(jar(File(root, "missing.json")), "$site/"), null, "no file")
    File(root, "bad.json").writeText("{not json")
    eq(hdr(jar(File(root, "bad.json")), "$site/"), null, "an unreadable file")
    val stale = File(root, "stale.json")
    stale.writeText("""[{"name":"old","value":"1","domain":"a.ck","hostOnly":false,"expires":${clock + 600_000}}]""")
    eq(hdr(jar(stale), "https://two.a.ck/"), null, "drop a stale public suffix cookie after an upgrade")
    // the first format (java.net's store, android-rallly-compat's merge): host-only by its uri, kept
    File(root, "v1.json").writeText("""[{"uri":"$site/api/better-auth/sign-in/email-otp","name":"better-auth.session_token","value":"tok","domain":"localhost.local",""" +
        """"path":"/","secure":false,"httpOnly":true,"version":1,"expires":${clock + 600_000}},""" +
        """{"uri":"http://app.example.com/","name":"d","value":"1","domain":".example.com","path":"/","secure":false,"httpOnly":false,"version":0,"expires":${clock + 600_000}}]""")
    val v1 = jar(File(root, "v1.json"))
    eq(hdr(v1, "$site/"), "better-auth.session_token=tok", "the first format's host-only cookie")
    eq(hdr(v1, "http://localhost.local/"), null, "... for localhost only")
    eq(hdr(v1, "http://www.example.com/"), "d=1", "the first format's Domain cookie")
    // at most 3000 cookies: the least recently used goes
    val many = jar()
    for (i in 0 until NNCookieJar.MAX_COOKIES) { set(many, "http://h$i.example/", "c=$i") }
    clock += 1
    hdr(many, "http://h0.example/")
    clock += 1
    set(many, "http://new.example/", "c=new")
    eq(many.all().size, NNCookieJar.MAX_COOKIES, "at most ${NNCookieJar.MAX_COOKIES} cookies")
    eq(hdr(many, "http://h1.example/"), null, "... the least recently used went")
    eq(hdr(many, "http://h0.example/"), "c=0", "... not one just sent")
    // at most 180 cookies per site (registrable domain, as Chrome; 6265bis §5.7 allows any per-domain bound, §6.1 asks
    // for at least 50): a third party a fetch() reaches cannot push the app's session out of the jar, from one host
    // (one response of 3050 cookies) nor from many hosts of its domain (21 hosts: HttpURLConnection follows 20 redirects)
    val quota = jar()
    set(quota, "https://app.example.com/", "session=mine; Path=/; Secure; Max-Age=3600")
    clock += 1
    set(quota, "https://tracker.adnet.com/", *Array(3050) { "t$it=v; Path=/" })
    eq(quota.all().size, 1 + NNCookieJar.MAX_COOKIES_PER_SITE, "Q1 3050 cookies of one host: ${NNCookieJar.MAX_COOKIES_PER_SITE} kept")
    for (h in 0..20) { clock += 1; set(quota, "https://x$h.adnet.com/", *Array(150) { "t$it=v; Path=/" }) }
    eq(hdr(quota, "https://app.example.com/"), "session=mine", "Q2 21 hosts × 150 cookies of adnet.com: the app's session stays")
    eq(quota.all().count { it.domain.endsWith("adnet.com") }, NNCookieJar.MAX_COOKIES_PER_SITE, "... adnet.com holds ${NNCookieJar.MAX_COOKIES_PER_SITE}")
    eq(hdr(quota, "https://x20.adnet.com/")?.contains("t149=v"), true, "Q3 the cookies just set stay (the least recently used of the site go)")
    val own = jar()
    set(own, "https://app.example.com/", *Array(180) { "c$it=v; Path=/" })
    eq(own.all().size, 180, "Q4 an app's own 180 cookies on one host: all kept (Chrome keeps 180)")
    for (suffix in listOf("co.in", "gov.uk", "blogspot.com", "s3.amazonaws.com", "a.ck", "a.kawasaki.jp", "xn--55qx5d.cn")) {
        val j = jar()
        set(j, "https://one.$suffix/", "shared=1; Domain=$suffix; Path=/")
        eq(hdr(j, "https://two.$suffix/"), null, "isolate tenants of $suffix")
        eq(NNCookies.site("one.$suffix"), "one.$suffix", "quota boundary at $suffix")
    }
    for (city in listOf("www.ck", "city.kawasaki.jp")) {
        eq(NNCookies.isPublicSuffix(city), false, "exception $city")
        eq(NNCookies.site("one.$city"), city, "quota boundary at exception $city")
    }
    eq(NNCookies.site("a.b.example.co.uk"), "example.co.uk", "site: a.b.example.co.uk")
    eq(NNCookies.site("x.vercel.app"), "x.vercel.app", "site: x.vercel.app")
    eq(NNCookies.site("10.0.2.2"), "10.0.2.2", "site: an IP address")
    eq(NNCookies.site("localhost"), "localhost", "site: localhost")
    // a response's cookies are written once (one file write and one onChange for the whole response)
    val batch = jar(File(root, "batch.json"))
    var writes = 0
    batch.onChange = { writes++ }
    set(batch, "$site/", "b1=1; Max-Age=60; Path=/", "b2=2; Max-Age=60; Path=/", "b3=3; Max-Age=60; Path=/")
    eq(writes, 1, "a response of 3 cookies: one write")
    eq(sorted(hdr(jar(File(root, "batch.json")), "$site/")), "b1=1; b2=2; b3=3", "... all three in the file")

    // onChange (web islands' copy of document.cookie, web/NNWebIslands.cookiesChanged): every change, a script's and a
    // response's, a removal, an expiry dropped on a read; a read alone and a refused write report none
    val watched = jar()
    var changes = 0
    watched.onChange = { changes++ }
    watched.setFromScript(URI("$site/"), "a=1; path=/"); eq(changes, 1, "onChange: a script's write")
    set(watched, "$site/", "h=1; HttpOnly; Max-Age=5"); eq(changes, 2, "onChange: a response's cookie")
    hdr(watched, "$site/", script = true); eq(changes, 2, "onChange: none for a read")
    watched.setFromScript(URI("$site/"), "h=2"); eq(changes, 2, "onChange: none for a refused write (HttpOnly kept)")
    eq(hdr(watched, "$site/", script = true), "a=1", "... the script view hides h")
    clock += 6_000
    hdr(watched, "$site/"); eq(changes, 3, "onChange: an expired cookie dropped on a read")
    watched.remove(URI("$site/"), "a"); eq(changes, 4, "onChange: a removal")

    root.deleteRecursively()
    if (failures.isNotEmpty()) {
        failures.forEach { println("FAIL: $it") }
        println("cookies: ${failures.size} of $checks checks failed")
        exitProcess(1)
    }
    println("cookies: $checks checks passed")
}
