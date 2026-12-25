// navigator.credentials + PublicKeyCredential (src/runtime/web/credentials.js: WebAuthn's passkeys) over a fake
// platform authenticator (`__fakeWebauthn`, the harness's __nnWeb.webauthn). The canned answers are a real registration
// and assertion of a software authenticator (the assertion's signature
// verifies with the SPKI below), so getPublicKey / getAuthenticatorData / toJSON are checked byte for byte. Expected
// values: WebAuthn L3 and Chrome 157's messages.
var check = nn.check;
var same = function (a, b, what) { check(JSON.stringify(a) === JSON.stringify(b), what + ": " + JSON.stringify(a)); };
var FX = {"create": {"id": "P-sWkHHviLy6QNHaqd784A", "rawId": "P-sWkHHviLy6QNHaqd784A", "type": "public-key", "authenticatorAttachment": "platform", "response": {"clientDataJSON": "eyJ0eXBlIjoid2ViYXV0aG4uY3JlYXRlIiwiY2hhbGxlbmdlIjoiWTNKbFlYUmxMV05vWVd4c1pXNW5aUzB3TVRJek5EVTJOemc1Iiwib3JpZ2luIjoiaHR0cHM6Ly9way5leGFtcGxlIn0", "attestationObject": "o2NmbXRkbm9uZWdhdHRTdG10oGhhdXRoRGF0YViUsMjqYDr2pGfcasBrV73go-7lfhH5Hyabbz0ntH-a145dAAAAAAAAAAAAAAAAAAAAAAAAAAAAED_rFpBx74i8ukDR2qne_OClAQIDJiABIVgg2XUj64_ZqFZgw4JEcciDqz7am8fpr24QSiGcKKlhNuEiWCAGUdL4fZKP3VEknmxXkN0Tx_UzxlzXyPfpL-88PJh56Q", "transports": ["internal", "hybrid"]}, "clientExtensionResults": {"credProps": {"rk": true}}}, "get": {"id": "P-sWkHHviLy6QNHaqd784A", "rawId": "P-sWkHHviLy6QNHaqd784A", "type": "public-key", "authenticatorAttachment": "platform", "response": {"clientDataJSON": "eyJ0eXBlIjoid2ViYXV0aG4uZ2V0IiwiY2hhbGxlbmdlIjoiWjJWMExXTm9ZV3hzWlc1blpTMHdNVEl6TkRVMk56ZzUiLCJvcmlnaW4iOiJodHRwczovL3BrLmV4YW1wbGUifQ", "authenticatorData": "sMjqYDr2pGfcasBrV73go-7lfhH5Hyabbz0ntH-a144dAAAAAA", "signature": "MEYCIQDjIKsKPMgpu325ifiTJAxF4zzKd4f31bk9amjKggQCJwIhANj9xjVIJ4HjOn_uk_vDrUx0YUmlDpZbRZMnupnTVD6d", "userHandle": "dXNlci00Mg"}, "clientExtensionResults": {}}, "authDataReg": "sMjqYDr2pGfcasBrV73go-7lfhH5Hyabbz0ntH-a145dAAAAAAAAAAAAAAAAAAAAAAAAAAAAED_rFpBx74i8ukDR2qne_OClAQIDJiABIVgg2XUj64_ZqFZgw4JEcciDqz7am8fpr24QSiGcKKlhNuEiWCAGUdL4fZKP3VEknmxXkN0Tx_UzxlzXyPfpL-88PJh56Q", "spki": {"es256": "3059301306072a8648ce3d020106082a8648ce3d03010703420004d97523eb8fd9a85660c3824471c883ab3eda9bc7e9af6e104a219c28a96136e10651d2f87d928fdd51249e6c5790dd13c7f533c65cd7c8f7e92fef3c3c9879e9", "rs256": "30820122300d06092a864886f70d01010105000382010f003082010a0282010100a9ff6a8e90d85b969a341fc3aaf2ef5374fe336e99f99ca6096cbeb80f9d54b66ddc6e3c3fa9b0ae7bbe4ba76da218ccad01fc51fe41e1bf211b4cc0cd613bdd1164952f05890fb6b01c3a4a3e176f0e030fe8f6c352068eb6d5e32f410b1a1f69cdaa57915fade5cd4b9d3ec3048f981e62fed839bb94d87eb0bec72f74942fde8a113d835e266bd7d682741a9aa86c6c1a3e457279b093bbeb848de37a44ae2ec9f3f3cce5df2e62c2f2248195ceed76e437dc2fbedc8719b2b292fb06df87cb0176a19e3cfaea9822f5abe9891073493c4fa5279020464f71c1391858bd8b54630e24c773adbba63c01af9b2151df85f1b783f3f1bec1d802cc41592a50950203010001", "ed25519": "302a300506032b6570032100c8bc783242d76d2805acbd61a32c5c0bb5806d70c8754d69596f578b14a42cf1"}, "attestation": {"rs256": "o2NmbXRkbm9uZWdhdHRTdG10oGhhdXRoRGF0YVkBSLDI6mA69qRn3GrAa1e94KPu5X4R-R8mm289J7R_mteORQAAAAAAAAAAAAAAAAAAAAAAAAAAAAEHpAEDAzkBACBZAQCp_2qOkNhblpo0H8Oq8u9TdP4zbpn5nKYJbL64D51Utm3cbjw_qbCue75Lp22iGMytAfxR_kHhvyEbTMDNYTvdEWSVLwWJD7awHDpKPhdvDgMP6PbDUgaOttXjL0ELGh9pzapXkV-t5c1LnT7DBI-YHmL-2Dm7lNh-sL7HL3SUL96KET2DXiZr19aCdBqaqGxsGj5Fcnmwk7vrhI3jekSuLsnz88zl3y5iwvIkgZXO7XbkN9wvvtyHGbKykvsG34fLAXahnjz66pgi9avpiRBzSTxPpSeQIEZPccE5GFi9i1RjDiTHc627pjwBr5shUd-F8beD8_G-wdgCzEFZKlCVIUMBAAE", "ed25519": "o2NmbXRkbm9uZWdhdHRTdG10oGhhdXRoRGF0YVhisMjqYDr2pGfcasBrV73go-7lfhH5Hyabbz0ntH-a145FAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQekAQEDJyAGIVggyLx4MkLXbSgFrL1hoyxcC7WAbXDIdU1pWW9XixSkLPE"}};
var P = { calls: [], pending: [], cancels: 0 };
globalThis.__fakeWebauthn = function (kind, json, id) {
  if (kind === "supported") return true;
  if (kind === "cancel") { P.cancels++; return; }
  P.calls.push({ kind: kind, options: json ? JSON.parse(json) : null }); P.pending.push(id);
};
var answer = function (error, value) { __nnWebResolve(P.pending.shift(), error, value); };
var S = {};
var settle = function (tag, p) { p.then(function (v) { S[tag] = { ok: v }; }, function (e) { S[tag] = { err: e.name + ": " + e.message, type: e.constructor.name }; }); };
var hex = function (buf) { return Array.prototype.map.call(new Uint8Array(buf), function (b) { return (b < 16 ? "0" : "") + b.toString(16); }).join(""); };
var bytes = function (s) { return new TextEncoder().encode(s); };
var lastOptions = function () { return P.calls[P.calls.length - 1].options; };
var creation = function () {
  return { publicKey: { rp: { name: "Probe", id: "pk.example" }, user: { id: bytes("user-42"), name: "ana@pk.example", displayName: "Ana" },
    challenge: bytes("create-challenge-0123456789").buffer, pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    timeout: 60000, excludeCredentials: [{ type: "public-key", id: new Uint8Array([1, 2, 3, 250]), transports: ["internal"] }],
    authenticatorSelection: { residentKey: "required", userVerification: "preferred" }, attestation: "none", extensions: { credProps: true } } };
};
var CC = "Failed to execute 'create' on 'CredentialsContainer': ";

globalThis.__scenario = [
  {
    name: "webauthn: the interfaces (feature tests of @simplewebauthn/browser, Chrome's shapes)",
    run() {
      check(typeof PublicKeyCredential === "function" && window.PublicKeyCredential !== undefined, "PublicKeyCredential (browserSupportsWebAuthn)");
      check("credentials" in navigator && navigator.credentials === navigator.credentials && navigator.credentials instanceof CredentialsContainer, "navigator.credentials, [SameObject]");
      same(Object.prototype.toString.call(navigator.credentials), "[object CredentialsContainer]", "toString tag");
      check(PublicKeyCredential.prototype instanceof Credential && AuthenticatorAttestationResponse.prototype instanceof AuthenticatorResponse, "inheritance");
      var thrown = "none";
      try { new PublicKeyCredential(); } catch (e) { thrown = e.name + ": " + e.message; }
      same(thrown, "TypeError: Failed to construct 'Credential': Illegal constructor", "no constructor");
      same(typeof PublicKeyCredential.parseCreationOptionsFromJSON + typeof PublicKeyCredential.getClientCapabilities, "functionfunction", "L3 statics");
      settle("uvpaa", PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
      settle("conditional", PublicKeyCredential.isConditionalMediationAvailable());
      answer(null, "true");
    },
  },
  {
    name: "webauthn: WebIDL errors before any native call",
    run() {
      same(S.uvpaa, { ok: true }, "isUserVerifyingPlatformAuthenticatorAvailable (the native's answer)");
      same(S.conditional, { ok: false }, "no conditional mediation (autofill)");
      var o = creation(); delete o.publicKey.challenge; settle("noChallenge", navigator.credentials.create(o));
      o = creation(); o.publicKey.challenge = "abc"; settle("strChallenge", navigator.credentials.create(o));
      o = creation(); delete o.publicKey.user.displayName; settle("noDisplayName", navigator.credentials.create(o));
      o = creation(); o.publicKey.user.id = new Uint8Array(65); settle("longUser", navigator.credentials.create(o));
      settle("noPublicKey", navigator.credentials.create({}));
      settle("password", navigator.credentials.get({ password: true }));
      var c = new AbortController(); c.abort();
      settle("aborted", navigator.credentials.create(Object.assign(creation(), { signal: c.signal })));
      settle("conditionalGet", navigator.credentials.get({ mediation: "conditional", publicKey: { challenge: new Uint8Array(16) } }));
    },
  },
  {
    name: "webauthn: the errors; create's options reach the native in their JSON form",
    run() {
      same(S.noChallenge.err, "TypeError: " + CC + "Failed to read the 'publicKey' property from 'CredentialCreationOptions': Failed to read the 'challenge' property from 'PublicKeyCredentialCreationOptions': Required member is undefined.", "missing challenge");
      same(S.strChallenge.err, "TypeError: " + CC + "Failed to read the 'publicKey' property from 'CredentialCreationOptions': Failed to read the 'challenge' property from 'PublicKeyCredentialCreationOptions': The provided value is not of type '(ArrayBuffer or ArrayBufferView)'.", "a string challenge");
      same(S.noDisplayName.type, "TypeError", "user.displayName required");
      same(S.longUser.err, "TypeError: User handle exceeds 64 bytes.", "user.id > 64 bytes");
      same(S.noPublicKey.err.split(":")[0], "NotSupportedError", "no publicKey");
      same(S.password, { ok: null }, "a password credential: null");
      same(S.aborted.err.split(":")[0], "AbortError", "an aborted signal rejects with its reason");
      same(S.conditionalGet.err.split(":")[0], "NotSupportedError", "conditional mediation");
      same(P.calls.length, 1, "no ceremony started by any of them (the call is isUVPAA's)");
      settle("create", navigator.credentials.create(creation()));
      settle("busy", navigator.credentials.get({ publicKey: { challenge: new Uint8Array(16) } }));
      same(lastOptions(), { attestation: "none", authenticatorSelection: { residentKey: "required", userVerification: "preferred", requireResidentKey: false },
        challenge: "Y3JlYXRlLWNoYWxsZW5nZS0wMTIzNDU2Nzg5", excludeCredentials: [{ type: "public-key", id: "AQID-g", transports: ["internal"] }], extensions: { credProps: true },
        pubKeyCredParams: [{ alg: -7, type: "public-key" }, { alg: -257, type: "public-key" }], rp: { name: "Probe", id: "pk.example" }, timeout: 60000,
        user: { id: "dXNlci00Mg", name: "ana@pk.example", displayName: "Ana" } }, "the creation options' JSON form (buffers base64url)");
      answer(null, JSON.stringify(FX.create));
    },
  },
  {
    name: "webauthn: the registration as PublicKeyCredential (bytes, getPublicKey, toJSON)",
    run() {
      same(S.busy.err, "OperationError: A request is already pending.", "one ceremony at a time (Chrome 158: OperationError)");
      var c = S.create.ok;
      check(c instanceof PublicKeyCredential && c.response instanceof AuthenticatorAttestationResponse, "a PublicKeyCredential with an attestation response");
      same([c.id, c.type, c.authenticatorAttachment], [FX.create.id, "public-key", "platform"], "id, type, attachment");
      check(c.rawId instanceof ArrayBuffer && c.response.clientDataJSON instanceof ArrayBuffer && c.response.attestationObject instanceof ArrayBuffer, "ArrayBuffers");
      same(JSON.parse(new TextDecoder().decode(c.response.clientDataJSON)).type, "webauthn.create", "clientDataJSON");
      same(c.response.getTransports(), ["hybrid", "internal"], "getTransports (sorted, as Chrome)");
      same(hex(c.response.getPublicKey()), FX.spki.es256, "getPublicKey: the SPKI node:crypto exports");
      same(c.response.getPublicKeyAlgorithm(), -7, "getPublicKeyAlgorithm");
      same(hex(c.response.getAuthenticatorData()), hex(Uint8Array.from(atob(FX.authDataReg.replace(/-/g, "+").replace(/_/g, "/")), function (ch) { return ch.charCodeAt(0); })), "getAuthenticatorData");
      same(c.getClientExtensionResults(), { credProps: { rk: true } }, "client extension results");
      var j = c.toJSON();
      same([j.id, j.rawId, j.type, j.response.attestationObject, j.response.clientDataJSON, j.response.publicKeyAlgorithm, j.response.authenticatorData],
        [FX.create.id, FX.create.rawId, "public-key", FX.create.response.attestationObject, FX.create.response.clientDataJSON, -7, FX.authDataReg], "toJSON (RegistrationResponseJSON)");
      settle("get", navigator.credentials.get({ publicKey: { challenge: bytes("get-challenge-0123456789"), allowCredentials: [], userVerification: "required" } }));
      same(lastOptions(), { allowCredentials: [], challenge: "Z2V0LWNoYWxsZW5nZS0wMTIzNDU2Nzg5", userVerification: "required", rpId: location.hostname },
        "the request options' JSON form (rpId defaults to the page's host)");
      answer(null, JSON.stringify(FX.get));
    },
  },
  {
    name: "webauthn: the assertion; RSA / Ed25519 keys; parse*FromJSON",
    run() {
      var c = S.get.ok;
      check(c.response instanceof AuthenticatorAssertionResponse, "an assertion response");
      same([hex(c.response.signature).length > 0, new TextDecoder().decode(c.response.userHandle)], [true, "user-42"], "signature, userHandle");
      same(c.toJSON().response, FX.get.response, "toJSON (AuthenticationResponseJSON) = the native's JSON");
      var rs = { id: "Bw", rawId: "Bw", response: { clientDataJSON: "e30", attestationObject: FX.attestation.rs256 } };
      settle("rsa", navigator.credentials.create(creation())); answer(null, JSON.stringify(rs));
      var p = PublicKeyCredential.parseCreationOptionsFromJSON({ rp: { name: "x" }, user: { id: "dXNlci00Mg", name: "a", displayName: "a" }, challenge: "AQID-g", pubKeyCredParams: [], excludeCredentials: [{ id: "AQ", type: "public-key" }] });
      same([hex(p.challenge), hex(p.user.id), hex(p.excludeCredentials[0].id)], ["010203fa", "757365722d3432", "01"], "parseCreationOptionsFromJSON");
      var bad = "none";
      try { PublicKeyCredential.parseRequestOptionsFromJSON({ challenge: "a*b" }); } catch (e) { bad = e.name; }
      same(bad, "EncodingError", "invalid base64url");
    },
  },
  {
    name: "webauthn: RSA key; Ed25519; a native error; abort and cancel",
    run() {
      same(hex(S.rsa.ok.response.getPublicKey()), FX.spki.rs256, "RSA getPublicKey");
      same(S.rsa.ok.response.getPublicKeyAlgorithm(), -257, "RSA algorithm");
      var ed = { id: "Bw", rawId: "Bw", response: { clientDataJSON: "e30", attestationObject: FX.attestation.ed25519 } };
      settle("ed", navigator.credentials.create(creation())); answer(null, JSON.stringify(ed));
      // (a second create in the same tick: the first is still pending until its answer's microtask)
      settle("sameTick", navigator.credentials.create(creation()));
    },
  },
  {
    name: "webauthn: Ed25519; InvalidStateError from the native; abort",
    run() {
      same(hex(S.ed.ok.response.getPublicKey()), FX.spki.ed25519, "Ed25519 getPublicKey");
      same(S.sameTick.err, "OperationError: A request is already pending.", "a create while one is pending: Chrome's OperationError, not InvalidStateError");
      settle("excluded", navigator.credentials.create(creation()));
      answer("InvalidStateError", "The user attempted to register an authenticator that contains one of the credentials already registered with the relying party.");
    },
  },
  {
    name: "webauthn: abort, and a ceremony right after it",
    run() {
      var c = new AbortController();
      settle("abort", navigator.credentials.get({ publicKey: { challenge: new Uint8Array(16) }, signal: c.signal }));
      var before = P.cancels;
      c.abort();
      S.cancelled = P.cancels - before;
      settle("afterAbort", navigator.credentials.get({ publicKey: { challenge: new Uint8Array(16), rpId: "pk.example" } }));
      S.afterAbortRpId = lastOptions().rpId;
      answer(null, "{}"); // the aborted ceremony's late answer is dropped
      answer("NotAllowedError", ""); // (answered in this step: a pending ceremony's timeout timer would hold the drain)
    },
  },
  {
    name: "webauthn: results of the native error and the abort; a later ceremony runs",
    run() {
      same(S.excluded.err.split(":")[0], "InvalidStateError", "excluded credential: InvalidStateError (simplewebauthn's ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED)");
      same(S.abort.err.split(":")[0], "AbortError", "abort rejects with the signal's reason");
      same(S.cancelled, 1, "abort cancels the native ceremony");
      same(S.afterAbortRpId, "pk.example", "the next ceremony starts at once after an abort");
      same(S.afterAbort.err, "NotAllowedError: The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client.", "NotAllowedError");
    },
  },
];
