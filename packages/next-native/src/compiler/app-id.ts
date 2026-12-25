// Keep this module dependency-free. The CLI needs the default before a checkout has its compiler dependencies.
/** The app's id without `ios.bundleId` (and `android.applicationId`): the CLI builds the app with it (cli/project.ts),
 *  @next-native/core/next sends it to the server (next.cjs appIds, signInScheme: the same literal, CommonJS). */
export const DEFAULT_BUNDLE_ID = 'dev.nextnative.app';
