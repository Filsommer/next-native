// no "use client": must not end up in the islands registry
export default function ServerOnly() {
  return <p>server</p>;
}
