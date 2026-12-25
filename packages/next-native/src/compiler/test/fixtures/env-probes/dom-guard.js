// a guard around DOM code (react-use's scrollbar width): folded, so the file stays native
// expect-held:
export function scrollbarWidth() {
  if (typeof document === "undefined") return 0;
  const o = document.createElement("div");
  document.body.appendChild(o);
  return o.offsetWidth - o.clientWidth;
}
