// A native download anchor shares its blob synchronously. A URL string shares the link.
import { document as documentLite } from "../web/document.js";
import { createObjectURL, revokeObjectURL } from "../web/file-reader.js";

export function saveAs(file, name) {
  const a = documentLite.createElement("a");
  a.download = name || file.name || "download";
  const blob = typeof file !== "string";
  a.href = blob ? createObjectURL(file) : file;
  try { a.click(); } finally { if (blob) revokeObjectURL(a.href); }
}
saveAs.saveAs = saveAs;
export default saveAs;
export { saveAs as "module.exports" };
