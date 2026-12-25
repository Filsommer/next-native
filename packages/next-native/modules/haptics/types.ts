// `@next-native/core/haptics`: haptics from code (SPEC §10.8). TypeScript resolves the package's "types" condition to this
// file; bundles get index.native.ts (islands, condition "next-native": the platform's feedback APIs, which follow the
// user's System Haptics / Touch feedback setting) or index.web.ts (Next's web build: navigator.vibrate where a browser
// has it, else nothing). For a haptic on a tap, prefer CSS: `className="native-haptic"` (tailwind.css).

/** UIImpactFeedbackGenerator's styles (Android: the closest HapticFeedbackConstants). */
export type ImpactStyle = 'light' | 'medium' | 'heavy' | 'soft' | 'rigid';

/** An impact (default `light`). */
export declare function impact(style?: ImpactStyle): void;
/** A selection change (a picker's tick). */
export declare function selection(): void;
/** A task succeeded (UINotificationFeedbackGenerator's success; Android CONFIRM). */
export declare function success(): void;
/** A task needs attention. */
export declare function warning(): void;
/** A task failed (Android REJECT). */
export declare function error(): void;
