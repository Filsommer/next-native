"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requestPlatform } from "@next-native/core/platform/server";

/** Which client called this Server Action: "web", "ios" or "android". */
export async function whoCalls() {
  return requestPlatform(await headers());
}

export async function signIn() {
  // (the fixture has no accounts) the app goes on to its onboarding, the website to its upgrade page
  redirect(requestPlatform(await headers()) === "web" ? "/upgrade" : "/welcome");
}
