// OTA integrity (compiler/ota-signing.ts; Swift twin NNOTASigning in ios/Runtime/App/NNDeploymentStore.swift, the same
// vectors): a published manifest is its JSON payload with `,"signature":[{"key":<id>,"sig":<base64>},…]` spliced before
// the closing brace; each signature is Ed25519 over `PREFIX + payload`, and the manifest is read from the payload that
// verified. Ed25519 is verified here in Kotlin (RFC 8032 §5.1.7, cofactorless as BoringSSL / CryptoKit): Android has it
// in java.security only from API 33.
package dev.nextnative.ota

import dev.nextnative.model.NNJSON
import java.math.BigInteger
import java.security.MessageDigest
import java.util.Base64

object NNOTASigning {
    val PREFIX: ByteArray = "next-native ota manifest v1\n".toByteArray(Charsets.UTF_8)
    private val SPLICE = ",\"signature\":[".toByteArray(Charsets.UTF_8)

    /** What a binary trusts: the embedded manifest's `signing` (public keys, base64; by id here), and whether it also adopts
     *  unsigned deployments (a debug or preview build). No key: signed deployments only (it adopts none). */
    class Trust(keys: List<String>, val unsigned: Boolean) {
        val keys: Map<String, ByteArray> = keys.mapNotNull { k ->
            val raw = try { Base64.getDecoder().decode(k) } catch (e: IllegalArgumentException) { null }
            if (raw != null && raw.size == 32) keyId(raw) to raw else null
        }.toMap()

        companion object {
            /** The embedded manifest's `signing` (null: none, signed deployments only). */
            fun of(signing: Any?): Trust {
                val o = signing as? Map<*, *>
                return Trust((o?.get("keys") as? List<*>)?.filterIsInstance<String>() ?: emptyList(), o?.get("unsigned") == true)
            }
        }
    }

    /** A public key's id: sha256(raw key)[0:8] in hex. */
    fun keyId(raw: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(raw).copyOf(8).joinToString("") { "%02x".format(it.toInt() and 0xFF) }

    class Split(val payload: ByteArray, val signatures: List<Pair<String, ByteArray>>)

    /** A manifest file's payload and signatures; none: unsigned (the payload is the file). */
    fun split(data: ByteArray): Split {
        val n = data.size
        if (n < SPLICE.size + 2 || data[n - 2] != ']'.code.toByte() || data[n - 1] != '}'.code.toByte()) return Split(data, emptyList())
        var at = -1
        var i = n - SPLICE.size
        while (i >= 0 && at < 0) { if ((SPLICE.indices).all { data[i + it] == SPLICE[it] }) at = i; i-- }
        if (at < 0) return Split(data, emptyList())
        val list = try { NNJSON.parse(data.copyOfRange(at + SPLICE.size - 1, n - 1)) as? List<*> } catch (e: Exception) { null } ?: return Split(data, emptyList())
        val sigs = list.mapNotNull { o ->
            val m = o as? Map<*, *> ?: return@mapNotNull null
            val key = m["key"] as? String ?: return@mapNotNull null
            val sig = (m["sig"] as? String)?.let { try { Base64.getDecoder().decode(it) } catch (e: IllegalArgumentException) { null } } ?: return@mapNotNull null
            key to sig
        }
        return Split(data.copyOfRange(0, at) + byteArrayOf('}'.code.toByte()), sigs)
    }

    /** Whether one of the trusted keys signed `payload`. */
    fun verified(payload: ByteArray, signatures: List<Pair<String, ByteArray>>, trust: Trust): Boolean {
        val message = PREFIX + payload
        return signatures.any { (key, sig) -> trust.keys[key]?.let { NNEd25519.verify(it, message, sig) } == true }
    }

    /** A downloaded manifest file of deployment `key` for this platform: the manifest and "ok", or why it is refused:
     *  "unsigned" (no signature, and this build adopts signed deployments only), "signature" (no trusted key signed these
     *  bytes: changed, or another key), "invalid" (it does not describe `key` on this platform), "older" (signed before
     *  the newest deployment this device took: `floor`, rollback protection). A build that adopts unsigned deployments
     *  checks neither signatures nor age. */
    fun check(data: ByteArray, key: String, platform: String, trust: Trust, floor: Double?): Pair<Map<String, Any?>?, String> {
        val s = split(data)
        if (!trust.unsigned) {
            if (s.signatures.isEmpty()) return null to "unsigned"
            if (!verified(s.payload, s.signatures, trust)) return null to "signature"
        }
        val m = NNOTAStore.manifest(s.payload, key) ?: return null to "invalid"
        if (m["platform"] != null && m["platform"] != platform) return null to "invalid"
        if (!trust.unsigned && floor != null && (NNJSON.asDouble(m["seq"]) ?: 0.0) < floor) return null to "older"
        return m to "ok"
    }

    /** Why deployment `key` was refused (`check`'s outcome), for the log and the error page (NNServerHints). */
    fun refusal(key: String, outcome: String): String = when (outcome) {
        "unsigned" -> "$key is not signed, and this release build adopts only deployments signed with its key (set NN_OTA_SIGNING_KEY where the server builds)"
        "signature" -> "$key is not signed with a key this app trusts (its manifest was changed, or signed with another key)"
        "older" -> "$key is older than the deployment this app runs (rollback protection; a deliberate rollback is signed again: next-native ota sign --rollback)"
        else -> "manifest of $key does not describe it"
    }
}

/** Ed25519 signature verification (RFC 8032), on BigInteger: ~ms per signature, run once per downloaded manifest. */
object NNEd25519 {
    private val P: BigInteger = BigInteger.ONE.shiftLeft(255).subtract(BigInteger.valueOf(19))
    private val L: BigInteger = BigInteger.ONE.shiftLeft(252).add(BigInteger("27742317777372353535851937790883648493"))
    private val D: BigInteger = BigInteger.valueOf(-121665).multiply(BigInteger.valueOf(121666).modInverse(P)).mod(P)
    private val D2: BigInteger = D.shiftLeft(1).mod(P)
    private val SQRT_M1: BigInteger = BigInteger.valueOf(2).modPow(P.subtract(BigInteger.ONE).shiftRight(2), P)
    private val ZERO = BigInteger.ZERO
    private val ONE = BigInteger.ONE

    /** A point in extended coordinates (x = X/Z, y = Y/Z, x·y = T/Z). */
    private class Pt(val x: BigInteger, val y: BigInteger, val z: BigInteger, val t: BigInteger)

    private val IDENTITY = Pt(ZERO, ONE, ONE, ZERO)
    private val BASE: Pt = run {
        val y = BigInteger.valueOf(4).multiply(BigInteger.valueOf(5).modInverse(P)).mod(P)
        val x = recoverX(y, false)!!
        Pt(x, y, ONE, x.multiply(y).mod(P))
    }

    private fun add(a: Pt, b: Pt): Pt {
        val pa = a.y.subtract(a.x).multiply(b.y.subtract(b.x)).mod(P)
        val pb = a.y.add(a.x).multiply(b.y.add(b.x)).mod(P)
        val c = a.t.multiply(D2).multiply(b.t).mod(P)
        val d = a.z.shiftLeft(1).multiply(b.z).mod(P)
        val e = pb.subtract(pa)
        val f = d.subtract(c)
        val g = d.add(c)
        val h = pb.add(pa)
        return Pt(e.multiply(f).mod(P), g.multiply(h).mod(P), f.multiply(g).mod(P), e.multiply(h).mod(P))
    }

    private fun mul(s: BigInteger, p: Pt): Pt {
        var q = IDENTITY
        for (i in s.bitLength() - 1 downTo 0) {
            q = add(q, q)
            if (s.testBit(i)) q = add(q, p)
        }
        return q
    }

    private fun recoverX(y: BigInteger, sign: Boolean): BigInteger? {
        if (y >= P) return null
        val y2 = y.multiply(y).mod(P)
        val x2 = y2.subtract(ONE).multiply(D.multiply(y2).add(ONE).modInverse(P)).mod(P)
        if (x2.signum() == 0) return if (sign) null else ZERO
        var x = x2.modPow(P.add(BigInteger.valueOf(3)).shiftRight(3), P)
        if (x.multiply(x).subtract(x2).mod(P).signum() != 0) x = x.multiply(SQRT_M1).mod(P)
        if (x.multiply(x).subtract(x2).mod(P).signum() != 0) return null
        if (x.testBit(0) != sign) x = P.subtract(x)
        return x
    }

    private fun littleEndian(b: ByteArray): BigInteger = BigInteger(1, b.reversedArray())

    private fun decode(b: ByteArray): Pt? {
        if (b.size != 32) return null
        val sign = (b[31].toInt() and 0x80) != 0
        val yb = b.copyOf()
        yb[31] = (yb[31].toInt() and 0x7F).toByte()
        val y = littleEndian(yb)
        val x = recoverX(y, sign) ?: return null
        return Pt(x, y, ONE, x.multiply(y).mod(P))
    }

    private fun encode(p: Pt): ByteArray {
        val zi = p.z.modInverse(P)
        val x = p.x.multiply(zi).mod(P)
        val y = p.y.multiply(zi).mod(P)
        val out = ByteArray(32)
        val be = y.toByteArray()
        for (i in 0 until minOf(32, be.size)) out[i] = be[be.size - 1 - i]
        if (x.testBit(0)) out[31] = (out[31].toInt() or 0x80).toByte()
        return out
    }

    /** Whether `signature` (64 bytes) is `publicKey`'s (32 bytes) Ed25519 signature of `message`. */
    fun verify(publicKey: ByteArray, message: ByteArray, signature: ByteArray): Boolean {
        if (publicKey.size != 32 || signature.size != 64) return false
        val a = decode(publicKey) ?: return false
        val rBytes = signature.copyOfRange(0, 32)
        val r = decode(rBytes) ?: return false
        val s = littleEndian(signature.copyOfRange(32, 64))
        if (s >= L) return false
        val sha = MessageDigest.getInstance("SHA-512")
        sha.update(rBytes); sha.update(publicKey); sha.update(message)
        val h = littleEndian(sha.digest()).mod(L)
        return encode(mul(s, BASE)).contentEquals(encode(add(r, mul(h, a))))
    }
}
