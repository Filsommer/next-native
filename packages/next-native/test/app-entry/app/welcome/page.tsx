import Link from "next/link";

// The app's onboarding: app only (proxy.ts sends a browser to /)
export default function Welcome() {
  return (
    <main>
      <h1>Welcome</h1>
      <p>Turn on reminders to get your plan each morning.</p>
      <Link href="/upgrade">Upgrade</Link>
    </main>
  );
}
