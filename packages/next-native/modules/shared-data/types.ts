/** `@next-native/core/shared-data`: values the app shares with its native extension targets (a home-screen widget, a share
 *  extension; README "Native extension targets"). iOS: the App Group's UserDefaults; Android: SharedPreferences; the
 *  web: localStorage. Each value is stored as its JSON text. */
export type JSONValue = string | number | boolean | null | JSONValue[] | { [key: string]: JSONValue };

/** The value stored under `key`, null when there is none. */
export declare function get<T extends JSONValue = JSONValue>(key: string): Promise<T | null>;
/** Stores a JSON value (null removes it). A widget shows it at its next timeline: call `reloadWidgets()` after. */
export declare function set(key: string, value: JSONValue): Promise<void>;
export declare function remove(key: string): Promise<void>;
/** Asks the app's home-screen widgets to update now (iOS: WidgetKit's timelines, `kind` one widget's kind; Android: the
 *  providers' onUpdate, `kind` one provider's class name). Nothing on the web. */
export declare function reloadWidgets(kind?: string): Promise<void>;
