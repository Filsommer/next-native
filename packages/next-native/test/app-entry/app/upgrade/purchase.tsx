"use client";
import { platform } from "@next-native/core/platform";

// App Store / Play rules: digital goods are bought in the app through the store; the website takes cards (Stripe).
// `platform` is a build-time constant: each build keeps only its branch.
export function Purchase() {
  if (platform === "web") return <a id="buy" href="https://checkout.stripe.com/c/pay/example">Pay with card</a>;
  return <button id="buy" onClick={() => alert(`buy with ${platform === "ios" ? "the App Store" : "Google Play"}`)}>Subscribe in the app</button>;
}
