import { cookies } from "next/headers";
import { control, sleep } from "../../control";

export default async function Login() {
  await cookies();
  await sleep(control().loginDelay);
  return (
    <main style={{ padding: "120px 24px 24px", textAlign: "center" }}>
      <h1 style={{ margin: 0, fontSize: 30 }}>Sign in</h1>
      <p style={{ opacity: 0.7, fontSize: 17 }}>The lab&apos;s /login (signed out).</p>
      <div style={{ margin: "32px auto 0", maxWidth: 320, height: 48, borderRadius: 24, background: "#f2f2f2" }} />
    </main>
  );
}
