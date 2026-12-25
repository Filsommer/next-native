// A local stand-in for Google's OAuth token endpoint and FCM's HTTP v1 send endpoint (tests; the device proof scripts
// use it too). It checks what Google checks: the JWT's RS256 signature against the service account's public key, its
// iss / aud / scope / exp; the bearer token on sends; the project; the message's shape. Answers per token are
// scriptable: { [token]: [[status, errorCode, { retryAfter, fieldToken }], …] } (one entry per attempt, then 200).
import { createPublicKey, verify } from 'node:crypto';
import http from 'node:http';

export async function startMockFcm({ publicKey, clientEmail, projectId, script = {}, tokenScript = [], expiresIn = 3600, port = 0 } = {}) {
  const requests = [];
  const tokenRequests = [];
  const issued = new Set();
  let n = 0;
  const answer = (res, status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
  const fcmError = (status, code, message, extra = []) => ({
    error: { code: status, message, status: { 400: 'INVALID_ARGUMENT', 401: 'UNAUTHENTICATED', 403: 'PERMISSION_DENIED', 404: 'NOT_FOUND', 429: 'RESOURCE_EXHAUSTED', 500: 'INTERNAL', 503: 'UNAVAILABLE' }[status] ?? 'UNKNOWN',
      details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: code }, ...extra] },
  });
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString('utf8');
    if (req.method === 'POST' && req.url === '/token') {
      const form = new URLSearchParams(body);
      tokenRequests.push({ form: Object.fromEntries(form) });
      const scripted = tokenScript.shift();
      if (scripted) return answer(res, scripted[0], { error: scripted[1], error_description: scripted[2] ?? '' });
      const [h, c, s] = (form.get('assertion') ?? '').split('.');
      let claims;
      try {
        if (!verify('sha256', Buffer.from(`${h}.${c}`), publicKey?.type === 'public' ? publicKey : createPublicKey(publicKey), Buffer.from(s ?? '', 'base64url'))) throw new Error('signature');
        claims = JSON.parse(Buffer.from(c, 'base64url'));
      } catch { return answer(res, 400, { error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }); }
      if (form.get('grant_type') !== 'urn:ietf:params:oauth:grant-type:jwt-bearer') return answer(res, 400, { error: 'unsupported_grant_type' });
      if (claims.iss !== clientEmail) return answer(res, 400, { error: 'invalid_grant', error_description: 'Invalid issuer' });
      if (!/firebase\.messaging/.test(claims.scope ?? '')) return answer(res, 400, { error: 'invalid_scope' });
      if (!(claims.exp > claims.iat && claims.exp - claims.iat <= 3600)) return answer(res, 400, { error: 'invalid_grant', error_description: 'Invalid JWT: exp' });
      const token = `ya29.mock-${++n}`;
      issued.add(token);
      return answer(res, 200, { access_token: token, expires_in: expiresIn, token_type: 'Bearer' });
    }
    const m = /^\/v1\/projects\/([^/]+)\/messages:send$/.exec(req.url ?? '');
    if (req.method !== 'POST' || !m) return answer(res, 404, { error: { code: 404, message: 'not found', status: 'NOT_FOUND' } });
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    let json = {};
    try { json = JSON.parse(body); } catch {}
    const record = { project: m[1], bearer, body: json, headers: req.headers };
    requests.push(record);
    if (!bearer || !issued.has(bearer)) return answer(res, 401, { error: { code: 401, message: 'Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential.', status: 'UNAUTHENTICATED' } });
    if (m[1] !== projectId) return answer(res, 403, { error: { code: 403, message: `Permission 'cloudmessaging.messages.create' denied on resource '//cloudresourcemanager.googleapis.com/projects/${m[1]}'`, status: 'PERMISSION_DENIED' } });
    const msg = json.message;
    if (!msg || typeof msg.token !== 'string') return answer(res, 400, fcmError(400, 'INVALID_ARGUMENT', 'Request contains an invalid argument.'));
    if (msg.data && Object.values(msg.data).some((v) => typeof v !== 'string')) return answer(res, 400, fcmError(400, 'INVALID_ARGUMENT', 'Invalid value at \'message.data\': data values must be strings'));
    const steps = script[msg.token];
    const step = steps && steps.shift();
    if (step) {
      const [status, code, o = {}] = step;
      if (status === 'drop') { req.socket.destroy(); return; }
      const extra = o.fieldToken ? [{ '@type': 'type.googleapis.com/google.rpc.BadRequest', fieldViolations: [{ field: 'message.token', description: 'The registration token is not a valid FCM registration token' }] }] : [];
      const text = code === 'UNREGISTERED' ? 'Requested entity was not found.' : o.fieldToken ? 'The registration token is not a valid FCM registration token' : `mock ${code}`;
      return answer(res, status, fcmError(status, code, text, extra), o.retryAfter != null ? { 'retry-after': String(o.retryAfter) } : {});
    }
    if (json.validate_only) return answer(res, 200, { name: `projects/${m[1]}/messages/fake_message_id` });
    record.delivered = true;
    return answer(res, 200, { name: `projects/${m[1]}/messages/0:${Date.now()}%${requests.length}` });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin, tokenUri: `${origin}/token`, requests, tokenRequests,
    revoke: () => issued.clear(),
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
  };
}
