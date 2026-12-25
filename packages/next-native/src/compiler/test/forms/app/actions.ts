"use server";

export async function save(prev: { saved?: string }, formData: FormData) {
  return { saved: String(formData.get("title")) };
}

export async function like(id: string, times: number) {
  return id.length + times;
}

export async function stamp(at: Date, note: string) {
  return `${at.toISOString()} ${note}`;
}
