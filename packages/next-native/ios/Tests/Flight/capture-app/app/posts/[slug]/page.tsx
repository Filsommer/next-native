import Link from "next/link";

export function generateStaticParams() {
  return [{ slug: "hello" }];
}

export default async function Post({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return (
    <article className="p-8">
      <h1>Post {slug}</h1>
      <Link href="/">Home</Link>
    </article>
  );
}
