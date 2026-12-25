# Compiler API

Use `@next-native/core/compiler` from Node tooling. Most apps only need the CLI.
Here `mode` is `"release"` or `"dev"` and `platform` is `"ios"` or `"android"`.

* `readConfig(projectDir)` returns `NativeConfig`. See [config](cli-and-config.md) and its feature links.
  `bakePolicy`, `prefetchPolicy`, `presentationDefaults` and `routePresentations` take a raw value and
  optional warning callback. `checkApp(projectDir, { all? })` returns findings, notes and file counts.
* `buildBundle({ projectDir, outDir, mode, serverUrl?, devServer?, platform?, bake?, unsignedUpdates? })`
  builds the manifest and assets. Keep signature checks for releases. `defaultBake(server, platform?)`,
  `selectBaked(statics, { bake, initialRoute, loadingFrom, platform, warn })`, `bakeSummary(baked)`
  and `webApisNote(left)` select and summarize embedded content.
* For routing and server data use `buildRouting`, `buildModuleMap`, `readServerReferences`,
  `basePath`, `cacheComponents`, `imageConfig` and `staleTimes`, each with `(projectDir, mode)`.
  `fetchPayload(origin, route)` reads Flight. `cssHrefs(payload)` and `devLoadableCssHrefs(projectDir)`
  find sheets. `htmlClasses(payload)` and `scanRootFont(projectDir)` supply root hints.
* `bundleStyles` takes `projectDir`, `outDir`, `hrefs`, `release`, optional `devServer`, `platform`,
  `rootClasses`. `woff2ToTtf(data)` converts font bytes. `convertStyles(inputs, options?)` takes
  sheets with `href`, `css`, optional `scope` (route/root) and `chunks`. Options are `rootFontScript`,
  `rootVarScript`, `textScale`, `rootClasses`, `sourceVars`, `rewriteUrl`, `debug`.
  Inspect `table`, `warnings`, `timings` and optional `debug`.
* `buildIslands` takes `projectDir`, `outFile`, `mode`, optional `moduleRoot`, `browserScope`, `platform`,
  `loading` (split/lazy), `deployment`, `env`, `watch`, `startAfter`, `onModule`, `onRebuild`, `onPatch`,
  `onPatched`, `onWebDeps`, `onWeb`, `onEnvChange`. Inspect `ok`, `error` and `web`. Close a watcher
  when finished. `scanModule(code, file, statements?, bare?)` detects DOM use.
  `domFindings(scan, registry, projectDir, config, keys?)` identifies affected boundaries.
* `buildWebIslands(options)` and `watchWebIslands(options, onBuild)` take `projectDir`, `outDir`,
  `mode`, `modules`, `css` and optional `platform`, `env`, `deps`, `moduleRoot`. Each module supplies
  `key`, `file`, `reason` (use web/config/recorded/auto), `why` and optional `exports`.
  `webIslandsCss(chunks)` combines ordered href/css pairs. Call the watcher's `close()` on cleanup.
* `nativeUse(projectDir, bundleDir)` returns `calls(module)`, `camera`, `barcode` and `review`.
  Pass the result optionally after `projectDir` to `discoverNative` or `discoverNativeAndroid`.
  Feed the discovery to `generateRegistration` or `generateAndroidRegistration` respectively.

For Next config use [withNextNative](updates.md). Its CommonJS module also exposes four untyped
helpers for tooling. `linkedRoots(projectDir, config?)` finds a linked checkout outside the root,
`signInScheme(projectDir)` resolves the callback scheme, `appIds(projectDir)` supplies environment
values for provider topics and `serverActionsKey(projectDir, env?)` checks for a derived action key.
