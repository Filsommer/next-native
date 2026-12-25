import { useEffect, useSyncExternalStore } from "react";
import { following, type Author, type Post } from "./posts";

export type Reaction = "liked" | "reposted" | "saved";
type State = {
  following: Author[];
  posts: Post[];
  flags: Record<string, Partial<Record<Reaction, boolean>>>;
  draft: string;
  replyTo?: string;
};

const key = "timeline.v1";
const initial: State = { following, posts: [], flags: {}, draft: "" };
const listeners = new Set<() => void>();
let current = initial;
let loaded = false;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function load() {
  if (loaded) return;
  loaded = true;
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      current = { ...initial, ...JSON.parse(raw) };
      listeners.forEach(fn => fn());
    }
  } catch { /* The same store also works without persistent storage. */ }
}

export function useTimeline() {
  const state = useSyncExternalStore(subscribe, () => current, () => initial);
  useEffect(load, []);
  return state;
}
function save(patch: Partial<State>) {
  current = { ...current, ...patch };
  listeners.forEach(fn => fn());
  try { localStorage.setItem(key, JSON.stringify(current)); } catch { /* In-memory only. */ }
}
export function toggle(id: string, key: Reaction) {
  const flags = current.flags[id];
  save({ flags: { ...current.flags, [id]: { ...flags, [key]: !flags?.[key] } } });
}
export function toggleFollowing(author: Author) {
  if (author === "you") return;
  const list = current.following;
  save({ following: list.includes(author) ? list.filter(a => a !== author) : [...list, author] });
}
export function publish(text: string, replyTo?: string, art?: Post["art"]) {
  const post: Post = { id: String(Date.now()), author: "you", text, age: "now", replyTo, art };
  save({ posts: [post, ...current.posts], draft: "", replyTo: undefined });
}
export function keepDraft(draft: string, replyTo?: string) {
  save({ draft, replyTo });
}
