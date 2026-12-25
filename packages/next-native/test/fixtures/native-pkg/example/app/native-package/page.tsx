import type { Metadata } from "next";
import Checks from "./checks";

export const metadata: Metadata = { title: "Native package" };

// The test package with native code (packages/next-native/test/fixtures/native-pkg, a `file:` dependency of a copy of
// the demo app:): its module "TestPkg" in Swift and Kotlin, called with the same
// JS; its Info.plist key / manifest meta-data + resource, entitlement, R8 rule and Maven artifact; the app hooks it
// records, and its events as DOM events on window.
export default function Page() {
  return (
    <main className="flex flex-col gap-4 px-5 py-8 font-sans">
      <h1 className="text-2xl font-semibold">Native package</h1>
      <Checks />
    </main>
  );
}
