// The reels' comments (/reels): a few seeded per reel (deterministic, so every device sees the same ones) and the ones
// posted from the feed, kept in this server process (gone when the server restarts).
export type Comment = { id: string; author: string; text: string; at: number; likes: number; hue: number };

const NAMES = ["juno.k", "pixel_rae", "marco.vfx", "sol.studio", "ana_bits", "theo.loops", "kiki.draws", "orbit.lab",
  "nils_wav", "maya.codes", "drift.cam", "lena.moves"];
const LINES = ["this is so satisfying 😍", "how long did this take to render?", "the colors on this one!!", "watched it 10 times",
  "ok but the loop is perfect", "need this as a wallpaper", "what software is this?", "the transition at the end 🔥",
  "came here from the other video", "my brain is calm now", "tutorial please 🙏", "first 🏁", "this deserves more views",
  "the music fits so well", "ffmpeg wizardry", "can't stop watching", "frame 3 is my favourite", "saving this"];
const SEEDED = 14;

const h = (n: number, salt: number) => ((n + 1) * 2654435761 + salt * 40503) % 1000003;
const store = ((globalThis as { __reelComments?: Map<number, Comment[]> }).__reelComments ??= new Map());

/** How many were posted on this reel (the rail's count adds them). */
export const postedCount = (reel: number) => store.get(reel)?.length ?? 0;

/** Newest first: the posted ones, then the seeded ones (minutes to days old). */
export function commentsOf(reel: number): Comment[] {
  const now = Date.now();
  const seeded = Array.from({ length: SEEDED }, (_, k): Comment => {
    const name = NAMES[h(reel * 31 + k, 1) % NAMES.length];
    return {
      id: `s${reel}-${k}`, author: name, text: LINES[h(reel * 31 + k, 2) % LINES.length],
      at: now - (k + 1) * (60_000 + (h(reel * 31 + k, 3) % 9) * 3_600_000), likes: h(reel * 31 + k, 4) % (k < 3 ? 4000 : 300),
      hue: (h(reel * 31 + k, 5) % 12) * 30,
    };
  });
  return [...(store.get(reel) ?? []), ...seeded];
}

export function addComment(reel: number, text: string): Comment {
  const c: Comment = { id: `p${reel}-${Date.now()}`, author: "you", text, at: Date.now(), likes: 0, hue: 200 };
  store.set(reel, [c, ...(store.get(reel) ?? [])]);
  return c;
}
