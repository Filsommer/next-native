import { headers } from "next/headers";
import { nativeRequestInfo } from "@next-native/core/platform/server";
import { signIn } from "../actions";
import { RequestProbe } from "./request-probe";

// The app's first screen (initialRoute); a page of the website too. The server knows which client asked.
export default async function Login() {
  const app = nativeRequestInfo(await headers());
  return (
    <main>
      <h1>Sign in</h1>
      <p id="client">{app ? `${app.platform} app ${app.app} (${app.build}), OS ${app.os}` : "web"}</p>
      <form action={signIn}>
        <button type="submit">Continue</button>
      </form>
      {/* scripts/app-entry-check.sh: one request of every kind, in the app only. A server component asks the request
          (`app`): `isNative` from @next-native/core/platform is the server build's constant here, always false */}
      {app && <RequestProbe />}
    </main>
  );
}
