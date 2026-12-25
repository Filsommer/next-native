// A sound from the server (scripts/app-entry-check.sh: <audio>'s requests carry the app's header): 0.25 s of 8 kHz
// silence as WAV, with the byte ranges AVPlayer asks for
const RATE = 8000, N = 2000;
const WAV = Buffer.alloc(44 + N, 0x80);
WAV.write("RIFF", 0); WAV.writeUInt32LE(36 + N, 4); WAV.write("WAVEfmt ", 8); WAV.writeUInt32LE(16, 16);
WAV.writeUInt16LE(1, 20); WAV.writeUInt16LE(1, 22); WAV.writeUInt32LE(RATE, 24); WAV.writeUInt32LE(RATE, 28);
WAV.writeUInt16LE(1, 32); WAV.writeUInt16LE(8, 34); WAV.write("data", 36); WAV.writeUInt32LE(N, 40);

export function GET(req: Request) {
  const headers = { "content-type": "audio/wav", "accept-ranges": "bytes", "cache-control": "no-store" };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  if (!m) return new Response(WAV, { headers });
  const start = m[1] ? +m[1] : WAV.length - +m[2];
  const end = m[1] && m[2] ? Math.min(+m[2], WAV.length - 1) : WAV.length - 1;
  return new Response(WAV.subarray(start, end + 1), { status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${WAV.length}` } });
}
