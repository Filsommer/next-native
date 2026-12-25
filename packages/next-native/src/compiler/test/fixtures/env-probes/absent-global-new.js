// env-probe-sweep skeptic r2: guards around a global islands lack (Audio) and a navigator member (connection): folded
// expect-held:
export function ding() { if (typeof document === "undefined") return "no sound"; new Audio("/ding.mp3").play(); return "played"; }
export function saveData() { return typeof document !== "undefined" ? navigator.connection.saveData : false; }
