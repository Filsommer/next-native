// `@next-native/core/alert`: a titled alert with the app's own buttons, React Native's Alert.alert (SPEC: the alert() row). TypeScript
// resolves the package's "types" condition to this file; bundles get index.native.ts (islands, condition
// "next-native": the system alert, UIAlertController / AlertDialog) or index.web.ts (Next's web build: a modal
// <dialog>). For a plain message or OK / Cancel, window.alert() / confirm() already show the system alert.

export type AlertButtonStyle = 'default' | 'cancel' | 'destructive';

export interface AlertButton {
  label: string;
  /** `cancel`: the platform's place for it (iOS: left of two, else last; Android: the negative button) and the
   *  answer to back / Escape; `destructive`: red. Default `default`. */
  style?: AlertButtonStyle;
  /** Called when this button closed the alert (before the promise resolves). */
  onPress?: () => void;
}

export interface AlertOptions {
  title: string;
  message?: string;
  /** In the order given (default: one "OK"). Android places up to three in its button bar, more stack. */
  buttons?: AlertButton[];
}

/** Shows the alert and resolves to the index of the button that closed it: the cancel button's for back / Escape,
 *  -1 when it closed without a button (no cancel button and the screen went away; on the web, an Escape the browser
 *  does not let the page refuse). */
export declare function alert(options: AlertOptions): Promise<number>;
