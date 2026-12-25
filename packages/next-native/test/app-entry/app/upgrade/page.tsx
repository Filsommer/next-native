import { headers } from "next/headers";
import { requestPlatform } from "@next-native/core/platform/server";
import { Purchase } from "./purchase";

// Both clients; the purchase differs (purchase.tsx). The server side can tell them apart too.
export default async function Upgrade() {
  const from = requestPlatform(await headers());
  return (
    <main>
      <h1>Upgrade</h1>
      <p id="server-saw">server saw {from}</p>
      <Purchase />
    </main>
  );
}
