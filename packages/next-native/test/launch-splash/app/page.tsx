import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { control, sleep } from "../control";

// Edge's landing: dynamic (cookies), nothing of it in the app's bundle; signed out it goes to /login
export default async function Home() {
  await cookies();
  const c = control();
  await sleep(c.delay);
  if (c.loggedIn === false) redirect("/login");
  return (
    <main style={{ padding: "96px 24px 24px" }}>
      <h1 style={{ margin: 0, fontSize: 34 }}>Home</h1>
      <p style={{ opacity: 0.7, fontSize: 17 }}>Rendered by the server {c.delay ? `after ${c.delay} ms` : "at once"}.</p>
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i} style={{ marginTop: 12, height: 56, borderRadius: 12, background: "#1f1f1f" }} />
      ))}
    </main>
  );
}
