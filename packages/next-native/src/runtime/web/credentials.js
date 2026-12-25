// navigator.credentials + PublicKeyCredential (WebAuthn L3: passkeys) over the platform's authenticator
// (SPEC §14 "Passkeys"): app code and libraries (@simplewebauthn/browser, Better Auth's passkey
// plugin, Auth.js's WebAuthn provider) run unchanged. What a browser does here is the native call's job:
//   * options → WebAuthn's JSON form (PublicKeyCredentialCreationOptionsJSON / …RequestOptionsJSON: buffers as
//     base64url), WebIDL's checks with Chrome's errors (required members, BufferSource members, user.id 1-64 bytes, a
//     signal already aborted, one ceremony at a time);
//   * the native answers RegistrationResponseJSON / AuthenticationResponseJSON (Android's Credential Manager speaks it;
//     iOS builds it from ASAuthorization's credential), wrapped here as PublicKeyCredential with ArrayBuffers;
//     getPublicKey / getAuthenticatorData / getPublicKeyAlgorithm read the attestation object (CBOR → COSE → SPKI), so
//     both twins answer alike;
//   * the relying party id: options' rp.id / rpId, else the page's host (as a browser). Natively the browser's
//     same-site rule (rp id = the origin's host or a registrable suffix of it) is replaced by the operating system's:
//     the app must be associated with the rp id's domain (iOS `webcredentials:` + apple-app-site-association; Android
//     Digital Asset Links), else NotAllowedError. clientDataJSON's origin is the platform's: iOS `https://<rp id>`,
//     Android `android:apk-key-hash:<…>` (the server lists it as an expected origin: docs/guides/passkeys.md).
// Native (__nnWeb.webauthn(kind, json, callbackId)): kind "create" / "get" resolves the response JSON or rejects with a
// DOMException name; "available" resolves "true" / "false"; "cancel" ends the ceremony on screen. Absent (an older
// shell, Android below 14): PublicKeyCredential is undefined, as in a browser without WebAuthn, and
// navigator.credentials rejects publicKey with NotSupportedError.
import { DOMException } from "./events.js";
import { nativeAsync } from "./window.js";

const g = globalThis;
const KEY = Symbol("internal");
const native = () => (typeof g.__nnWeb?.webauthn === "function" ? g.__nnWeb : null);
export const webauthnSupported = () => native() !== null && g.__nnWeb.webauthn("supported", "", -1) !== false;

// ---- bytes ----
const ABC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const INDEX = new Map([...ABC].map((c, i) => [c, i]).concat([["+", 62], ["/", 63]]));
/** base64url without padding (WebAuthn's JSON form). */
export function b64url(bytes) {
  let s = "", i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    s += ABC[n >> 18] + ABC[(n >> 12) & 63] + ABC[(n >> 6) & 63] + ABC[n & 63];
  }
  if (bytes.length - i === 1) { const n = bytes[i] << 16; s += ABC[n >> 18] + ABC[(n >> 12) & 63]; }
  else if (bytes.length - i === 2) { const n = (bytes[i] << 16) | (bytes[i + 1] << 8); s += ABC[n >> 18] + ABC[(n >> 12) & 63] + ABC[(n >> 6) & 63]; }
  return s;
}
/** base64url (padding and the standard alphabet tolerated) -> ArrayBuffer; null when not base64. */
export function fromB64url(s) {
  if (typeof s !== "string") return null;
  s = s.replace(/=+$/, "");
  if (s.length % 4 === 1) return null;
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let bits = 0, acc = 0, j = 0;
  for (const c of s) {
    const v = INDEX.get(c);
    if (v === undefined) return null;
    acc = (acc << 6) | v; bits += 6;
    if (bits >= 8) { bits -= 8; out[j++] = (acc >> bits) & 255; }
  }
  return out.buffer;
}
const isBuffer = (v) => v instanceof ArrayBuffer || ArrayBuffer.isView(v) || Object.prototype.toString.call(v) === "[object ArrayBuffer]";
const bytesOf = (v) => (ArrayBuffer.isView(v) ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : new Uint8Array(v));
const copy = (buf) => (buf ? buf.slice(0) : null);

// ---- WebIDL conversion (Chrome's messages: "Failed to read the 'x' property from 'Y': …") ----
const read = (dict, member, where) => `Failed to read the '${member}' property from '${where}': `;
const required = (dict, member, where, path) => {
  if (dict[member] === undefined) throw new TypeError(path + read(dict, member, where) + "Required member is undefined.");
  return dict[member];
};
function bufferMember(dict, member, where, path) {
  const v = dict[member];
  if (!isBuffer(v)) throw new TypeError(path + read(dict, member, where) + "The provided value is not of type '(ArrayBuffer or ArrayBufferView)'.");
  return b64url(bytesOf(v));
}
const dictionary = (v, what, path) => {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object" && typeof v !== "function") throw new TypeError(path + `The provided value is not of type '${what}'.`);
  return v;
};
function descriptors(list, member, where, path) {
  if (list === undefined) return undefined;
  if (list === null || typeof list !== "object" || typeof list[Symbol.iterator] !== "function")
    throw new TypeError(path + read(null, member, where) + "The object must have a callable @@iterator property.");
  const p = path + read(null, member, where);
  return Array.from(list, (d) => {
    d = dictionary(d, "PublicKeyCredentialDescriptor", p);
    const out = { type: String(required(d, "type", "PublicKeyCredentialDescriptor", p)) };
    out.id = bufferMember(d, "id", "PublicKeyCredentialDescriptor", p);
    if (d.transports !== undefined) out.transports = Array.from(d.transports, String);
    return out;
  });
}
/** Extension inputs in their JSON form (buffers -> base64url, at any depth: prf's eval / evalByCredential, largeBlob.write). */
function extensionsJSON(v) {
  if (isBuffer(v)) return b64url(bytesOf(v));
  if (Array.isArray(v)) return v.map(extensionsJSON);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, extensionsJSON(x)]));
  return v;
}

/** PublicKeyCredentialCreationOptions -> its JSON form (WebIDL order: members in lexicographic order). */
function creationJSON(o, path) {
  const W = "PublicKeyCredentialCreationOptions";
  o = dictionary(o, W, path);
  const out = {};
  if (o.attestation !== undefined) out.attestation = String(o.attestation);
  if (o.attestationFormats !== undefined) out.attestationFormats = Array.from(o.attestationFormats, String);
  if (o.authenticatorSelection !== undefined) {
    const s = dictionary(o.authenticatorSelection, "AuthenticatorSelectionCriteria", path + read(o, "authenticatorSelection", W));
    out.authenticatorSelection = {};
    for (const k of ["authenticatorAttachment", "residentKey", "userVerification"]) if (s[k] !== undefined) out.authenticatorSelection[k] = String(s[k]);
    out.authenticatorSelection.requireResidentKey = !!s.requireResidentKey;
  }
  required(o, "challenge", W, path);
  out.challenge = bufferMember(o, "challenge", W, path);
  const exclude = descriptors(o.excludeCredentials, "excludeCredentials", W, path);
  if (exclude) out.excludeCredentials = exclude;
  if (o.extensions !== undefined) out.extensions = extensionsJSON(dictionary(o.extensions, "AuthenticationExtensionsClientInputs", path + read(o, "extensions", W)));
  if (o.hints !== undefined) out.hints = Array.from(o.hints, String);
  const params = required(o, "pubKeyCredParams", W, path);
  if (params === null || typeof params !== "object" || typeof params[Symbol.iterator] !== "function")
    throw new TypeError(path + read(o, "pubKeyCredParams", W) + "The object must have a callable @@iterator property.");
  const pp = path + read(o, "pubKeyCredParams", W);
  out.pubKeyCredParams = Array.from(params, (p) => {
    p = dictionary(p, "PublicKeyCredentialParameters", pp);
    const alg = Number(required(p, "alg", "PublicKeyCredentialParameters", pp));
    return { alg: Math.trunc(alg) || 0, type: String(required(p, "type", "PublicKeyCredentialParameters", pp)) };
  });
  const rp = dictionary(required(o, "rp", W, path), "PublicKeyCredentialRpEntity", path + read(o, "rp", W));
  const rpPath = path + read(o, "rp", W);
  out.rp = { name: String(required(rp, "name", "PublicKeyCredentialRpEntity", rpPath)) };
  if (rp.id !== undefined) out.rp.id = String(rp.id);
  if (o.timeout !== undefined) out.timeout = Number(o.timeout) >>> 0;
  const userPath = path + read(o, "user", W);
  const user = dictionary(required(o, "user", W, path), "PublicKeyCredentialUserEntity", userPath);
  const U = "PublicKeyCredentialUserEntity";
  const displayName = String(required(user, "displayName", U, userPath));
  required(user, "id", U, userPath);
  const id = bufferMember(user, "id", U, userPath);
  out.user = { id, name: String(required(user, "name", U, userPath)), displayName };
  return out;
}

/** PublicKeyCredentialRequestOptions -> its JSON form. */
function requestJSON(o, path) {
  const W = "PublicKeyCredentialRequestOptions";
  o = dictionary(o, W, path);
  const out = {};
  const allow = descriptors(o.allowCredentials, "allowCredentials", W, path);
  out.allowCredentials = allow ?? [];
  required(o, "challenge", W, path);
  out.challenge = bufferMember(o, "challenge", W, path);
  if (o.extensions !== undefined) out.extensions = extensionsJSON(dictionary(o.extensions, "AuthenticationExtensionsClientInputs", path + read(o, "extensions", W)));
  if (o.hints !== undefined) out.hints = Array.from(o.hints, String);
  if (o.rpId !== undefined) out.rpId = String(o.rpId);
  if (o.timeout !== undefined) out.timeout = Number(o.timeout) >>> 0;
  out.userVerification = o.userVerification === undefined ? "preferred" : String(o.userVerification);
  return out;
}

// ---- CBOR (RFC 8949, the subset authenticators write) → COSE key → SPKI ----
function cbor(bytes, at = 0, depth = 0) {
  if (depth > 32) throw new Error("cbor: nesting too deep");
  if (at >= bytes.length) throw new Error("cbor: truncated input");
  const head = bytes[at], major = head >> 5, info = head & 31;
  let len = info, next = at + 1;
  if (info === 24) {
    if (next + 1 > bytes.length) throw new Error("cbor: truncated length");
    len = bytes[next]; next += 1;
  } else if (info === 25) {
    if (next + 2 > bytes.length) throw new Error("cbor: truncated length");
    len = (bytes[next] << 8) | bytes[next + 1]; next += 2;
  } else if (info === 26) {
    if (next + 4 > bytes.length) throw new Error("cbor: truncated length");
    len = ((bytes[next] << 24) >>> 0) + (bytes[next + 1] << 16) + (bytes[next + 2] << 8) + bytes[next + 3]; next += 4;
  } else if (info > 26) throw new Error("cbor: unsupported length");
  const rem = bytes.length - next;
  switch (major) {
    case 0: return [len, next];
    case 1: return [-1 - len, next];
    case 2:
      if (len > rem) throw new Error("cbor: truncated bytes");
      return [bytes.slice(next, next + len), next + len];
    case 3:
      if (len > rem) throw new Error("cbor: truncated text");
      return [new g.TextDecoder().decode(bytes.slice(next, next + len)), next + len];
    case 4: {
      if (len > rem) throw new Error("cbor: truncated array");
      const a = [];
      for (let i = 0; i < len; i++) { const [v, n] = cbor(bytes, next, depth + 1); a.push(v); next = n; }
      return [a, next];
    }
    case 5: {
      if (len > (rem >> 1)) throw new Error("cbor: truncated map");
      const m = new Map();
      for (let i = 0; i < len; i++) { const [k, n] = cbor(bytes, next, depth + 1); const [v, n2] = cbor(bytes, n, depth + 1); m.set(k, v); next = n2; }
      return [m, next];
    }
    case 7: return [info === 20 ? false : info === 21 ? true : null, next];
    default: throw new Error("cbor: unsupported type");
  }
}
/** authData's parts: the attested credential's COSE key (a Map) and its algorithm. */
function attestedKey(authData) {
  if (authData.length < 55 || !(authData[32] & 0x40)) return null;
  const idLen = (authData[53] << 8) | authData[54];
  const [key] = cbor(authData, 55 + idLen);
  return key instanceof Map ? key : null;
}
const der = (tag, body) => {
  const n = body.length;
  const len = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return Uint8Array.of(tag, ...len, ...body);
};
const derInt = (b) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; b = b.slice(i); return der(0x02, b[0] & 0x80 ? Uint8Array.of(0, ...b) : b); };
const hex = (s) => Uint8Array.from(s.match(/../g), (h) => parseInt(h, 16));
/** A COSE key as SubjectPublicKeyInfo DER (what Chrome's getPublicKey returns): EC2 P-256, OKP Ed25519, RSA; else null. */
function spki(key) {
  const kty = key.get(1);
  if (kty === 2 && key.get(-1) === 1) return Uint8Array.of(...hex("3059301306072a8648ce3d020106082a8648ce3d030107034200"), 4, ...key.get(-2), ...key.get(-3));
  if (kty === 1 && key.get(-1) === 6) return Uint8Array.of(...hex("302a300506032b6570032100"), ...key.get(-2));
  if (kty === 3) {
    const rsa = der(0x30, Uint8Array.of(...derInt(key.get(-1)), ...derInt(key.get(-2))));
    return der(0x30, Uint8Array.of(...hex("300d06092a864886f70d0101010500"), ...der(0x03, Uint8Array.of(0, ...rsa))));
  }
  return null;
}

// ---- the interfaces ----
const illegal = (name) => new TypeError(`Failed to construct '${name}': Illegal constructor`);
const S = new WeakMap(); // object → its internal slots

export class Credential {
  constructor(key) { if (key !== KEY) throw illegal("Credential"); }
  get id() { return S.get(this).id; }
  get type() { return S.get(this).type; }
  get [Symbol.toStringTag]() { return "Credential"; }
}

export class AuthenticatorResponse {
  constructor(key) { if (key !== KEY) throw illegal("AuthenticatorResponse"); }
  get clientDataJSON() { return S.get(this).clientDataJSON; }
  get [Symbol.toStringTag]() { return "AuthenticatorResponse"; }
}

export class AuthenticatorAttestationResponse extends AuthenticatorResponse {
  get attestationObject() { return S.get(this).attestationObject; }
  getTransports() { return S.get(this).transports.slice(); }
  getAuthenticatorData() { return copy(this.#parsed().authData?.buffer ?? null) ?? new ArrayBuffer(0); }
  getPublicKey() { const k = this.#parsed().key; const d = k && spki(k); return d ? d.buffer : null; }
  getPublicKeyAlgorithm() { const k = this.#parsed().key; return k ? k.get(3) : -7; }
  #parsed() {
    const s = S.get(this);
    if (!s.parsed) {
      s.parsed = {};
      try {
        const [att] = cbor(new Uint8Array(s.attestationObject));
        const authData = att instanceof Map ? att.get("authData") : null;
        if (authData) s.parsed = { authData, key: attestedKey(authData) };
      } catch { /* an attestation object that is not CBOR: no key, as Chrome without one */ }
    }
    return s.parsed;
  }
  get [Symbol.toStringTag]() { return "AuthenticatorAttestationResponse"; }
}

export class AuthenticatorAssertionResponse extends AuthenticatorResponse {
  get authenticatorData() { return S.get(this).authenticatorData; }
  get signature() { return S.get(this).signature; }
  get userHandle() { return S.get(this).userHandle; }
  get [Symbol.toStringTag]() { return "AuthenticatorAssertionResponse"; }
}

/** Client extension outputs from their JSON form (prf.results.first / second, largeBlob.blob are buffers). */
function extensionResults(json) {
  const out = { ...(json && typeof json === "object" ? json : {}) };
  if (out.prf?.results) out.prf = { ...out.prf, results: Object.fromEntries(Object.entries(out.prf.results).map(([k, v]) => [k, fromB64url(v) ?? v])) };
  if (typeof out.largeBlob?.blob === "string") out.largeBlob = { ...out.largeBlob, blob: fromB64url(out.largeBlob.blob) };
  return out;
}
function extensionResultsJSON(r) {
  const out = { ...r };
  if (out.prf?.results) out.prf = { ...out.prf, results: Object.fromEntries(Object.entries(out.prf.results).map(([k, v]) => [k, isBuffer(v) ? b64url(bytesOf(v)) : v])) };
  if (out.largeBlob?.blob && isBuffer(out.largeBlob.blob)) out.largeBlob = { ...out.largeBlob, blob: b64url(bytesOf(out.largeBlob.blob)) };
  return out;
}

export class PublicKeyCredential extends Credential {
  get rawId() { return S.get(this).rawId; }
  get response() { return S.get(this).response; }
  get authenticatorAttachment() { return S.get(this).attachment; }
  getClientExtensionResults() { return extensionResults(S.get(this).extensions); }
  toJSON() {
    const s = S.get(this), r = s.response, enc = (b) => b64url(new Uint8Array(b));
    let response;
    if (r instanceof AuthenticatorAttestationResponse) {
      const key = r.getPublicKey();
      response = { clientDataJSON: enc(r.clientDataJSON), authenticatorData: enc(r.getAuthenticatorData()), transports: r.getTransports(),
        ...(key ? { publicKey: enc(key) } : {}), publicKeyAlgorithm: r.getPublicKeyAlgorithm(), attestationObject: enc(r.attestationObject) };
    } else {
      response = { clientDataJSON: enc(r.clientDataJSON), authenticatorData: enc(r.authenticatorData), signature: enc(r.signature),
        ...(r.userHandle ? { userHandle: enc(r.userHandle) } : {}) };
    }
    return { id: s.id, rawId: enc(s.rawId), response, authenticatorAttachment: s.attachment, clientExtensionResults: extensionResultsJSON(this.getClientExtensionResults()), type: s.type };
  }
  static isUserVerifyingPlatformAuthenticatorAvailable() { return available(); }
  static isConditionalMediationAvailable() { return Promise.resolve(false); }
  static getClientCapabilities() {
    return available().then((uv) => ({ conditionalCreate: false, conditionalGet: false, hybridTransport: uv, passkeyPlatformAuthenticator: uv,
      userVerifyingPlatformAuthenticator: uv, relatedOrigins: false, signalAllAcceptedCredentials: false, signalCurrentUserDetails: false, signalUnknownCredential: false }));
  }
  static parseCreationOptionsFromJSON(json) { return parseOptions(json, "parseCreationOptionsFromJSON", true); }
  static parseRequestOptionsFromJSON(json) { return parseOptions(json, "parseRequestOptionsFromJSON", false); }
  get [Symbol.toStringTag]() { return "PublicKeyCredential"; }
}

let availability = null;
const available = () => (availability ??= nativeAsync((id) => native().webauthn("available", "", id)).then((v) => v === "true" || v === true, () => false));

/** parseCreationOptionsFromJSON / parseRequestOptionsFromJSON: the JSON form with its base64url members as ArrayBuffers. */
function parseOptions(json, name, creation) {
  const fail = (m) => `Failed to execute '${name}' on 'PublicKeyCredential': ${m}`;
  if (json === null || typeof json !== "object") throw new TypeError(fail("The provided value is not of type '" + (creation ? "PublicKeyCredentialCreationOptionsJSON" : "PublicKeyCredentialRequestOptionsJSON") + "'."));
  const buf = (v, what) => {
    const b = typeof v === "string" ? fromB64url(v) : null;
    if (!b) throw new DOMException(fail(`'${what}' contains invalid base64url data`), "EncodingError");
    return b;
  };
  const desc = (list, what) => list?.map((d) => ({ ...d, id: buf(d.id, what) }));
  const out = { ...json, challenge: buf(json.challenge, "challenge") };
  if (creation) {
    out.user = { ...json.user, id: buf(json.user?.id, "user.id") };
    if (json.excludeCredentials) out.excludeCredentials = desc(json.excludeCredentials, "excludeCredentials");
  } else if (json.allowCredentials) out.allowCredentials = desc(json.allowCredentials, "allowCredentials");
  return out;
}

/** The native's response JSON -> PublicKeyCredential. */
function credential(json, creation) {
  const j = JSON.parse(json), r = j.response ?? {};
  const response = new (creation ? AuthenticatorAttestationResponse : AuthenticatorAssertionResponse)(KEY);
  S.set(response, creation
    ? { clientDataJSON: fromB64url(r.clientDataJSON), attestationObject: fromB64url(r.attestationObject), transports: Array.isArray(r.transports) ? r.transports.map(String).sort() : [] }
    : { clientDataJSON: fromB64url(r.clientDataJSON), authenticatorData: fromB64url(r.authenticatorData), signature: fromB64url(r.signature),
        userHandle: r.userHandle ? fromB64url(r.userHandle) : null });
  const c = new PublicKeyCredential(KEY);
  const rawId = fromB64url(j.rawId ?? j.id);
  S.set(c, { id: b64url(new Uint8Array(rawId)), type: "public-key", rawId, response, attachment: j.authenticatorAttachment ?? "platform", extensions: j.clientExtensionResults ?? {} });
  return c;
}

const NOT_ALLOWED = "The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client.";
let pending = null; // the ceremony on screen: { settle(error) }

function ceremony(kind, options, method) {
  const path = `Failed to execute '${method}' on 'CredentialsContainer': `;
  const where = kind === "create" ? "CredentialCreationOptions" : "CredentialRequestOptions";
  const o = dictionary(options, where, path);
  if (o.signal !== undefined && o.signal !== null && !(o.signal instanceof g.AbortSignal))
    throw new TypeError(path + read(o, "signal", where) + "Failed to convert value to 'AbortSignal'.");
  if (o.publicKey === undefined || !native() || !webauthnSupported()) {
    if (kind === "get" && o.publicKey === undefined && (o.password || o.federated || o.identity || o.otp)) return Promise.resolve(null);
    throw new DOMException(o.publicKey === undefined ? "Only exactly one of 'password', 'federated', and 'publicKey' credential types are currently supported."
      : "The user agent does not support public key credentials.", "NotSupportedError");
  }
  const json = kind === "create" ? creationJSON(o.publicKey, path + read(o, "publicKey", where)) : requestJSON(o.publicKey, path + read(o, "publicKey", where));
  if (kind === "create") {
    const n = fromB64url(json.user.id).byteLength;
    if (n < 1 || n > 64) throw new TypeError(n ? "User handle exceeds 64 bytes." : "The `user.id` attribute must be at least 1 byte long.");
    if (json.rp.id === undefined) json.rp.id = g.location.hostname;
    if (!json.pubKeyCredParams.length) json.pubKeyCredParams = [{ alg: -7, type: "public-key" }, { alg: -257, type: "public-key" }];
    json.pubKeyCredParams = json.pubKeyCredParams.filter((p) => p.type === "public-key");
    if (!json.pubKeyCredParams.length) throw new DOMException("Required parameters missing in `options.publicKey.pubKeyCredParams`.", "NotSupportedError");
  } else if (json.rpId === undefined) json.rpId = g.location.hostname;
  if (o.mediation === "conditional") throw new DOMException("Conditional mediation is not supported on this platform.", "NotSupportedError");
  const signal = o.signal ?? null;
  if (signal?.aborted) return Promise.reject(signal.reason);
  if (pending) throw new DOMException("A request is already pending.", "OperationError"); // (Chrome's name: InvalidStateError means "already registered" to libraries)
  return new Promise((resolve, reject) => {
    let timer = 0;
    const done = () => { pending = null; g.clearTimeout(timer); signal?.removeEventListener("abort", onAbort); };
    const stop = (error) => { if (pending !== self) return; done(); native().webauthn("cancel", "", -1); reject(error); };
    const self = { stop };
    const onAbort = () => stop(signal.reason);
    pending = self;
    signal?.addEventListener("abort", onAbort);
    // the ceremony's timeout (ms; Chrome's bounds: 10 s - 10 min, 5 min without one): NotAllowedError, as a browser
    const ms = json.timeout === undefined ? 300000 : Math.min(600000, Math.max(10000, json.timeout));
    timer = g.setTimeout(() => stop(new DOMException(NOT_ALLOWED, "NotAllowedError")), ms);
    nativeAsync((id) => native().webauthn(kind, JSON.stringify(json), id)).then(
      (answer) => { if (pending !== self) return; done(); try { resolve(credential(answer, kind === "create")); } catch (e) { reject(new DOMException(`Bad response from the platform authenticator: ${e.message}`, "UnknownError")); } },
      // (NotAllowedError: Chrome's text, the platform's reason after it: "not associated with domain …")
      (e) => { if (pending !== self) return; done(); reject(e.name === "NotAllowedError" ? new DOMException(e.message ? `${NOT_ALLOWED} (${e.message})` : NOT_ALLOWED, "NotAllowedError") : e); });
  });
}

export class CredentialsContainer {
  constructor(key) { if (key !== KEY) throw illegal("CredentialsContainer"); }
  create(options) { try { return ceremony("create", options, "create"); } catch (e) { return Promise.reject(e); } }
  get(options) { try { return ceremony("get", options, "get"); } catch (e) { return Promise.reject(e); } }
  store() { return Promise.reject(new DOMException("Storing credentials is not supported on this platform.", "NotSupportedError")); }
  preventSilentAccess() { return Promise.resolve(undefined); }
  get [Symbol.toStringTag]() { return "CredentialsContainer"; }
}

let container = null;
export const credentials = () => (container ??= new CredentialsContainer(KEY));
