// better-auth 1.7 client/focus-manager.mjs: an || early exit, the document kept in a local (document-lite natively)
// expect-held: false
export class WindowFocusManager {
	listeners = new Set();
	setFocused(focused) { this.listeners.forEach((listener) => listener(focused)); }
	setup() {
		if (typeof window === "undefined" || typeof document === "undefined" || typeof window.addEventListener === "undefined") return () => {};
		const target = document;
		const visibilityHandler = () => { if (document.visibilityState === "visible") this.setFocused(true); };
		target.addEventListener("visibilitychange", visibilityHandler, false);
		return () => { target.removeEventListener("visibilitychange", visibilityHandler, false); };
	}
}
