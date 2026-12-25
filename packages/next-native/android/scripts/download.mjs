/**
 * The bytes at `url`. A server error (5xx, 429) or a dropped connection gets two more tries: one hiccup of a CDN must
 * not end a build. Any other status fails at once. Callers check the bytes against their pinned sha256.
 * @param {string} url @param {{ tries?: number, waitMs?: number }} [options]
 */
export async function download(url, { tries = 3, waitMs = 1000 } = {}) {
  for (let i = 1; ; i++) {
    let retry = true;
    try {
      const res = await fetch(url);
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      retry = res.status >= 500 || res.status === 429;
      await res.body?.cancel();
      throw new Error(`HTTP ${res.status}`);
    } catch (e) {
      if (!retry || i >= tries) throw e;
    }
    await new Promise((done) => setTimeout(done, waitMs * i));
  }
}
