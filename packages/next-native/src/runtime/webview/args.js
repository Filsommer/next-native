// Preserve the input fields a native handler reads from a DOM or React event. The original
// event can contain a window or a cycle. For other arguments, reject an invalid call before
// native state can change. In particular JSON substitutes null for a function in an array.
export function callArgs(args) {
  // UI SDK change callbacks receive (value, details). Cancellation is synchronous
  // in the browser. Forward its state, leaving the local cancel method there.
  const details = args[1];
  if (args.length === 2 && typeof details?.reason === "string" && typeof details.source === "string"
    && typeof details.cancel === "function" && typeof details.canceled === "boolean") {
    const { cancel, ...snapshot } = details;
    args = [args[0], snapshot];
  }
  return JSON.parse(JSON.stringify(args, plain));
}

function plain(key, value) {
  if (typeof value === "function") {
    throw new TypeError("next-native: a function cannot cross from a web island to native as an argument. Pass a value or call a native function that performs the update.");
  }
  if ((typeof Node !== "undefined" && value instanceof Node) || (typeof window !== "undefined" && value === window)) {
    throw new TypeError("next-native: pass the data from a DOM node or window to native code.");
  }
  if (value && typeof value === "object" && ((typeof Event !== "undefined" && value instanceof Event) || "nativeEvent" in value)) {
    const t = value.target || {};
    return { type: value.type, target: { value: t.value, checked: t.checked, name: t.name, id: t.id } };
  }
  return value;
}
