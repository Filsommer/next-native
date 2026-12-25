// The native pasteboard supports text. There is no execCommand fallback after a denied write.
export default async function copy(text, options) {
  try {
    await globalThis.navigator.clipboard.writeText(String(text));
    options?.onCopy?.(null);
    return true;
  } catch {
    return false;
  }
}
