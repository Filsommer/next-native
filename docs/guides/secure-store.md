# Secure storage checks

[Read the guide](../pages/sign-in.md).

Use `@next-native/core/secure-store` for small secrets on the device. Verify `isSecure()` before writing. Confirm that the web implementation rejects a write by default and that sign-out removes the entry. Never opt into plain storage for tokens.

Keep an existing `HttpOnly` session cookie. For client-held strings, call `setItem`, `getItem` and `removeItem` from effects or event handlers. Handle `E_UNAVAILABLE` before first unlock. Web reads default to `null`. Native entries do not migrate with backups. If sharing Keychain groups, list the app’s own group first to keep entries private to it.
