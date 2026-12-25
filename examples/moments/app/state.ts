"use client";
import { useEffect, useSyncExternalStore } from "react";
import type { Post } from "./data";

export type Message = { text: string; time: number; photoCount: number };
export type Thread = { read?: boolean; draft?: string; sent?: Message[] };

type State = {
  chats: Record<string, Thread>;
  drafts: Record<string, string>;
  liked: string[];
  saved: string[];
  following: number[];
  seen: number[];
  comments: Record<string, string[]>;
  own: Post[];
  story: string;
  shared: Record<number, string[]>;
};
const initial: State = {
  chats: {},
  drafts: {},
  liked: [],
  saved: [],
  following: [1, 2, 3, 4],
  seen: [],
  comments: {},
  own: [],
  story: "run",
  shared: {},
};
let state = initial;
let loaded = false;
const key = "moments.demo.1";
const watchers = new Set<() => void>();
function subscribe(fn: () => void) {
  watchers.add(fn);
  return () => {
    watchers.delete(fn);
  };
}
function emit() {
  for (const fn of watchers) fn();
}
export function useSocial() {
  const data = useSyncExternalStore(
    subscribe,
    () => state,
    () => initial,
  );
  useEffect(() => {
    if (loaded) return;
    loaded = true;
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        state = { ...initial, ...JSON.parse(raw) };
        emit();
      }
    } catch {
      /* The demo can run in memory. */
    }
  }, []);
  return data;
}
export function change(update: Partial<State>) {
  state = { ...state, ...update };
  try {
    localStorage.setItem(key, JSON.stringify(state));
  } catch {
    /* Use memory until the next launch. */
  }
  emit();
}
export function toggle<T>(values: T[], item: T) {
  return values.includes(item) ? values.filter((v) => v !== item) : [...values, item];
}
