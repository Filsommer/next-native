import Link from "next/link";

// The website's landing page (web only: proxy.ts sends the app to /login)
export default function Landing() {
  return (
    <main>
      <h1>Acme</h1>
      <p>Plan your week in one place.</p>
      <p><Link href="/pricing">Pricing</Link> · <Link href="/login">Sign in</Link></p>
    </main>
  );
}
