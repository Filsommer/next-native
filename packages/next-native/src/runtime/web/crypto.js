// crypto.getRandomValues / randomUUID (SecRandomCopyBytes) and crypto.subtle.digest (CommonCrypto SHA-1/2). The
// rest of SubtleCrypto is not provided.
import { DOMException } from "./events.js";
import { bytesOf } from "./encoding.js";

const native = () => globalThis.__nnWeb;
const INTEGER_ARRAYS = new Set(["Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array", "BigInt64Array", "BigUint64Array"]);
const DIGESTS = new Set(["SHA-1", "SHA-256", "SHA-384", "SHA-512"]);

export class SubtleCrypto {
  async digest(algorithm, data) {
    const name = String(typeof algorithm === "object" && algorithm !== null ? algorithm.name : algorithm).toUpperCase();
    if (!DIGESTS.has(name)) throw new DOMException(`Unrecognized algorithm name: ${name}`, "NotSupportedError");
    return native().digest(name, bytesOf(data).slice()).buffer;
  }
  get [Symbol.toStringTag]() { return "SubtleCrypto"; }
}

export class Crypto {
  #subtle = new SubtleCrypto();
  get subtle() { return this.#subtle; }
  getRandomValues(array) {
    if (!ArrayBuffer.isView(array) || !INTEGER_ARRAYS.has(array[Symbol.toStringTag])) {
      throw new DOMException("The provided ArrayBufferView is not an integer array type.", "TypeMismatchError");
    }
    if (array.byteLength > 65536) throw new DOMException(`The ArrayBufferView's byte length (${array.byteLength}) exceeds the number of bytes of entropy available via this API (65536).`, "QuotaExceededError");
    native().randomBytes(bytesOf(array));
    return array;
  }
  randomUUID() { return native().randomUUID(); }
  get [Symbol.toStringTag]() { return "Crypto"; }
}
