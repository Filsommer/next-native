// The reels feed (/reels): an endless list over 20 local clips (public/reels: `npm run media` makes them with ffmpeg).
import { postedCount } from "./reels-comments";
export type Reel = {
  id: number; src: string; poster: string; author: string; caption: string; song: string;
  likes: number; comments: number; shares: number; hue: number;
};
export const PAGE = 6;
const CLIPS = 20;
const AUTHORS = ["mara.codes", "devon_k", "lumen.studio", "pixelpaul", "aiko.moves", "the.orbit", "nina_draws", "rafa.wav"];
const WORDS = ["SUNRISE", "FRACTAL", "LIFE", "CANDY", "RULE 110", "BARS", "LAGOON", "SPECTRUM", "DIVE", "CITRUS",
  "NEON", "GRID", "VORTEX", "PAL", "MINT", "ORBIT", "RULE 30", "DUSK", "PRISM", "EMBER"];
const TAGS = ["#loop", "#generative", "#colors", "#satisfying", "#nextjs", "#native", "#ffmpeg", "#motion"];
const SONGS = ["original sound", "Lo-fi Drift · Kaleo", "Night Bus · Juno", "Static Bloom · Ayla", "Sunday Tape · M. Ruiz"];

// A small deterministic hash so the server and every client agree on the counts.
const h = (n: number, salt: number) => ((n + 1) * 2654435761 + salt * 40503) % 1000003;

export function reel(i: number): Reel {
  const c = (i % CLIPS) + 1, f = String(c).padStart(2, "0");
  return {
    id: i, src: `/reels/r${f}.mp4`, poster: `/reels/r${f}.jpg`,
    author: AUTHORS[h(i, 1) % AUTHORS.length],
    caption: `${WORDS[c - 1].toLowerCase()} in ${6 + ((c - 1) % 5)} seconds ${TAGS[h(i, 2) % TAGS.length]} ${TAGS[h(i, 3) % TAGS.length]}`,
    song: SONGS[h(i, 4) % SONGS.length],
    likes: 120 + (h(i, 5) % 98000), comments: 3 + (h(i, 6) % 2400) + postedCount(i), shares: 1 + (h(i, 7) % 900), hue: (c * 18) % 360,
  };
}

export function reels(offset: number, count = PAGE): Reel[] {
  return Array.from({ length: count }, (_, k) => reel(offset + k));
}
