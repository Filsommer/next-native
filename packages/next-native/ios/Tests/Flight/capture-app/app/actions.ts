"use server";

export async function send(data: FormData) {
  console.log("send", data.get("q"));
}
