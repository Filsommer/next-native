export const authors = {
  you: ["Alex Rivera", "alex", "#755ccd", "#dca87f", "#291b17"],
  mira: ["Mira Chen", "miramakes", "#f7b551", "#ffcfaa", "#291a30"],
  jay: ["Jay Okafor", "jaycodes", "#3f887c", "#a06146", "#1a1621"],
  pia: ["Pia Torres", "pia", "#c3819b", "#d69772", "#663328"],
  finn: ["Finn Walter", "finndesign", "#42769b", "#efb78e", "#c46533"],
  aki: ["Aki Sato", "aki", "#7789b8", "#f1ad8c", "#242034"],
  leo: ["Leo Kim", "leobuilds", "#d57553", "#dca67e", "#382041"],
} as const;

export type Author = keyof typeof authors;
export const photos: Record<Author, string> = {
  you: "/face-0.jpg", mira: "/face-1.jpg", jay: "/face-2.jpg", pia: "/face-3.jpg",
  finn: "/face-4.jpg", aki: "/face-5.jpg", leo: "/face-6.jpg",
};
export const topics = ["For you", "Following", "Next.js", "React"] as const;
export type Topic = typeof topics[number];

export type Post = {
  id: string;
  author: Author;
  age: string;
  text: string;
  likes?: number;
  reposts?: number;
  replies?: number;
  quote?: { author: Author; text: string };
  art?: [string, string];
  topic?: "Next.js" | "React";
  replyTo?: string;
};

export const following: Author[] = ["jay", "aki", "pia"];
export const samples: Post[] = [
  { id: "sky", author: "mira", age: "3h", likes: 4012, reposts: 166, replies: 170,
    text: "I made a little sky that fits in your pocket.\n\nAfter a week of drawing light, I finally have a northern lights wallpaper I want to keep.\n\nHere’s the midnight version.",
    art: ["/aurora.jpg", "Turquoise and violet aurora over a silhouette of mountains"] },
  { id: "details", author: "jay", age: "9m", likes: 182, reposts: 19, replies: 12, topic: "React",
    text: "This might be my favorite part of building for a phone.",
    quote: { author: "aki", text: "Open the keyboard, type half a thought, then switch tabs and come back. Is your draft still there?" } },
  { id: "route", author: "leo", age: "22m", topic: "Next.js", likes: 125, reposts: 18, replies: 7,
    text: "My Next.js project has five pages and no server. I put the whole thing in airplane mode on the train today. Everything still worked." },
  { id: "lagoon", author: "pia", age: "46m", likes: 837, reposts: 32, replies: 4,
    text: "Water study, take three. Picked every color from the same five minutes at the beach.",
    art: ["/lagoon.jpg", "A blue lagoon illustration"] },
  { id: "profile", author: "aki", age: "1h", topic: "React", likes: 349, replies: 26, reposts: 52,
    text: "The profiler told me a single heart tap was re-rendering every post in my React feed. I owe that little red heart an apology." },
  { id: "travel", author: "finn", age: "2h", likes: 505, reposts: 11, replies: 15,
    text: "Postcard from the desert. There’s always one more shade of orange.",
    art: ["/dunes.jpg", "Illustrated dunes stretching into the distance"] },
  { id: "build", author: "jay", age: "3h", topic: "Next.js", likes: 645, replies: 32, reposts: 61,
    text: "I’ve been timing the first useful tap instead of just the first pixel. Different results, different priorities." },
  { id: "photos", author: "mira", age: "4h", likes: 492, replies: 28, reposts: 18,
    text: "I’m collecting out-of-focus street lights. One for the lock screen.",
    art: ["/bokeh.jpg", "A soft field of colored circles of light"] },
  { id: "tabs", author: "finn", age: "4h", topic: "React", likes: 19, replies: 6, reposts: 3,
    text: "Best gesture in any app? Tap the active tab again to return to the top." },
  { id: "shell", author: "aki", age: "5h", topic: "Next.js", likes: 80, replies: 2, reposts: 9,
    text: "My rule for a shared Next.js layout. If changing the route moves the toolbar, the toolbar probably lives one folder too deep." },
  { id: "phone", author: "pia", age: "6h", topic: "React", likes: 228, replies: 4, reposts: 16,
    text: "Today’s design review was a walk around the block with a phone in one hand and a coffee in the other." },
  { id: "train", author: "jay", age: "8h", topic: "Next.js", likes: 37, replies: 5, reposts: 2,
    text: "I keep a screenshot of the slowest screen from each release. The ones that disappear from the album are my favorite changelog." }
];
