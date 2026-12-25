"use server";
import { reels, reel, PAGE } from "@/lib/reels-data";
import { addComment, commentsOf } from "@/lib/reels-comments";

// The next page of the endless feed (a Server Action, as an infinite list on the web would load it).
export async function loadReels(offset: number) {
  return { items: reels(offset), next: offset + PAGE };
}

export type CommentsState = { items: ReturnType<typeof commentsOf>; count: number; error?: string };

// A reel's comments, when its sheet opens.
export async function getComments(id: number): Promise<CommentsState> {
  return { items: commentsOf(id), count: reel(id).comments };
}

// The sheet's form (useActionState, bound to the reel): adds the comment, answers with the list and the new count.
export async function postComment(id: number, _prev: CommentsState, form: FormData): Promise<CommentsState> {
  const text = String(form.get("text") ?? "").trim().slice(0, 300);
  if (text) addComment(id, text);
  return { items: commentsOf(id), count: reel(id).comments, error: text ? undefined : "Write something first" };
}
