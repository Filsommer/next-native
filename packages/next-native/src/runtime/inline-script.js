// The compiler and both placement paths must agree on which elements count toward the
// prerendered occurrences of a body. Attribute names are lowercase as in HTML.
export function countsAsInlineScript(attrs) {
  if ("src" in attrs || "nomodule" in attrs || "data-nscript" in attrs || "language" in attrs || attrs.id === "_R_") return false;
  const type = String(attrs.type ?? "").trim().toLowerCase();
  return !type || /^(text|application)\/(java|ecma)script$/.test(type);
}
