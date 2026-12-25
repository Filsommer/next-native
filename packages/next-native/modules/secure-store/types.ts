// `@next-native/core/secure-store` (SPEC §14.1, docs/guides/secure-store.md): a small secret (a token) kept by the OS.
// TypeScript resolves the package's "types" condition to this file; bundles get index.native.ts (islands, condition
// "next-native") or index.web.ts (Next's web build and web islands: in a next-native web island it calls the native
// module through the shell; in a browser setItem rejects E_UNAVAILABLE unless the app called allowPlaintextWebStorage(),
// whose localStorage fallback is NOT protected: see isSecure).
//
// iOS: Keychain generic passwords, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly (readable while locked once the
// phone was unlocked after boot; never in a backup or on another device). Android: one AES-256-GCM Android Keystore key
// encrypting the whole map in noBackupFilesDir. Both: deleted with the app (iOS clears items left by an earlier install).
// Meant for small strings (tokens, a few KB); values are not shared between apps (iOS: service
// "next-native.secure-store.<bundle id>"; with Keychain Sharing the items sit in the first keychain-access-groups
// entry, where the group's other apps can read them by that service: docs/guides/secure-store.md).

/** The value stored under `key`, or null (always null in a browser without allowPlaintextWebStorage()). */
export declare function getItem(key: string): Promise<string | null>;
/** Stores `value` under `key` (replacing any). In a browser it rejects with code E_UNAVAILABLE (nothing stored) unless
 *  allowPlaintextWebStorage() was called. */
export declare function setItem(key: string, value: string): Promise<void>;
/** Removes `key` (nothing when absent). */
export declare function removeItem(key: string): Promise<void>;
/** True when values are kept by the OS's protected store (the app on iOS / Android, its web islands too); false in a
 *  browser, which has no protected store (setItem rejects, or with allowPlaintextWebStorage() keeps plain localStorage
 *  that any script on the origin can read). */
export declare function isSecure(): Promise<boolean>;
/** Opts in to plain localStorage in a browser (`allow` false: back to rejecting); isSecure() stays false; no effect in
 *  the app, whose store is always the OS's. Plain text on disk, readable by every script on the origin. */
export declare function allowPlaintextWebStorage(allow?: boolean): void;
