// `next-native/secure-store` on Android (SPEC §14.1; the twin of ../ios/SecureStoreModule.swift): one AES-256-GCM key
// in the Android Keystore (alias "next-native.secure-store": generated in the TEE and never leaves it; StrongBox is not
// requested, it is much slower and not on every device) encrypts the whole
// key -> value map as one blob (the keys are hidden too) in noBackupFilesDir/nn-secure-store: never in a cloud backup
// nor a device-to-device transfer. The key needs no unlocked screen (as iOS's AfterFirstUnlock class); the file is
// credential-encrypted storage, there after the first unlock. Uninstall deletes the key and the file. A file the key
// cannot open (restored from elsewhere, key lost or invalidated: then deleted) counts as empty and is replaced at the next write.
//
// Calls run in order on one thread (the first key generation can take ~100 ms) and settle from there.

package dev.nextnative.modules.securestore

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import dev.nextnative.model.NNJSON
import dev.nextnative.modules.NNModule
import dev.nextnative.modules.NNModuleContext
import dev.nextnative.modules.NNModuleError
import dev.nextnative.modules.NNPromise
import java.io.File
import java.security.KeyStore
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

class SecureStoreModule(private val context: NNModuleContext) : NNModule {
    companion object {
        const val moduleName = "SecureStore"
        private const val ALIAS = "next-native.secure-store"
        private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "nn-secure-store").apply { isDaemon = true } }
    }

    private val file: File get() = File(context.context.noBackupFilesDir, "nn-secure-store")

    override fun call(method: String, args: List<Any?>, promise: NNPromise) {
        val key = args.getOrNull(0) as? String
        val value = args.getOrNull(1) as? String
        if (key == null || (method == "setItem" && value == null)) return promise.reject("E_ARGS", "SecureStore.$method: expected string arguments")
        io.execute {
            try {
                when (method) {
                    "getItem" -> promise.resolve(read()[key])
                    "setItem" -> { write(read().apply { put(key, value!!) }); promise.resolve(null) }
                    "removeItem" -> { val m = read(); if (m.remove(key) != null) write(m); promise.resolve(null) }
                    else -> promise.reject("E_NO_METHOD", "SecureStore.$method does not exist")
                }
            } catch (e: NNModuleError) {
                promise.reject(e.code, e.message ?: "")
            } catch (e: Exception) {
                promise.reject("E_KEYSTORE", e.toString())
            }
        }
    }

    private fun secretKey(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply { init(spec) }.generateKey()
    }

    /** The map; empty when there is no file or the key cannot open it. File: [12-byte IV][ciphertext + 16-byte tag]. */
    private fun read(): LinkedHashMap<String, String> {
        val out = LinkedHashMap<String, String>()
        val bytes = try { file.readBytes() } catch (e: java.io.FileNotFoundException) { return out }
        if (bytes.size < 12 + 16) return out
        val plain = try {
            Cipher.getInstance("AES/GCM/NoPadding").run {
                init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, bytes, 0, 12))
                doFinal(bytes, 12, bytes.size - 12)
            }
        } catch (e: javax.crypto.AEADBadTagException) { return out }
        catch (e: java.security.InvalidKeyException) { // the key was invalidated: the next write makes a new one
            KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(ALIAS)
            return out
        }
        val json = NNJSON.parse(String(plain, Charsets.UTF_8)) as? Map<*, *> ?: return out
        for ((k, v) in json) if (k is String && v is String) out[k] = v
        return out
    }

    private fun write(map: Map<String, String>) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, secretKey()) } // the Keystore picks the IV
        val sealed = cipher.iv + cipher.doFinal(JSONObject(map).toString().toByteArray(Charsets.UTF_8))
        val tmp = File(file.path + ".tmp")
        tmp.writeBytes(sealed)
        if (!tmp.renameTo(file)) throw NNModuleError("E_IO", "could not write ${file.name}")
    }
}
