# next-native reference

The [next-native skill](../packages/next-native/skill/next-native/SKILL.md) contains the commands,
configuration, API options and examples. This page explains the runtime behavior behind them.
See [browser and native behavior](../packages/next-native/skill/next-native/SKILL.md#browser-and-native-behavior)
before working around a difference in app code.

See [native behavior and migration](../packages/next-native/skill/next-native/references/native-options.md)
for markup, component props and app defaults. For slow refreshes, layout reads and text updates,
see [performance patterns](../packages/next-native/skill/next-native/references/performance.md).
The same references ship under `node_modules/@next-native/core/skill/next-native/references/` if you installed the package.

## Compatibility check

`npx next-native check` flags potential differences in source files. A finding includes a file, line,
status (`✗ not supported`, `! partial`), consequence and fix. The scan can miss web islands, including
explicit `"use web"` components and wrappers around a layout. Check for `nn-web` in `npx next-native inspect`.

```
components/ui/resizable.tsx:4  ! partial  react-resizable-panels (uses DOMRect)
    this client file renders in a web island: a WebView in place of the native views, with its own React tree (…)
    fix: fine as it is when a WebView in place is acceptable ("use web" in the file says so in the source); to stay native: …
app/page.tsx:7  ✗ not supported  class columns-2 → columns: 2
    ignored natively (iOS and Android): the declaration is dropped
app/mail/page.tsx:32  ✗ not supported  <iframe>
    not rendered natively yet: the frame stays empty
```

The scan needs installed dependencies and can run without a build, device or network.

* **CSS and Tailwind classes**: every CSS file the app imports goes through the app's own pipeline (next.config's
  Turbopack loaders such as `@tailwindcss/turbopack`, or its PostCSS plugins such as `@tailwindcss/postcss`) and through
  the style converter. What the converter drops is a finding where the app wrote the rule, or where its markup uses the class.
* **DOM APIs and libraries**: the release islands build's DOM scan (never written; without a `next build` of the app,
  a dev session's first-build scan, and `check` says so). Detected web islands are named with the import or API that needs a DOM, one finding per package entry the files import (a UI kit's
  `@ui-sdk/react/carousel` and `@ui-sdk/react/command` are two, as the build makes each importer its own island) with
  every file importing it; a
  package's own client component a Server Component renders (pliny's search button) is named at the app's import of
  it, and says that it renders natively first and re-mounts as a web island where its DOM code runs; a DOM call in an
  event handler, which stays native and fails there, is `not supported`.
* **HTML elements** native does not render: `iframe`, `canvas`, `math`,
  `embed`/`object`, `map`, custom elements and `contentEditable`. Not
  inside web islands, where they work.
* **Inline `style={{…}}` properties** the converter drops (`columnCount`), asked of the converter as the same
  declaration (on a motion element Motion's transform keys `x`, `scale`, `rotate`… are the shim's, not findings).
* **A web island around a layout's `{children}`** puts every page under that layout in one WebView.
  `check` can flag the wrapper at the layout's element
  (`app/layout.tsx:12  ! partial  <Providers> → <ThemeRoot> around {children} is a web island (components/theme.tsx)`).
  If another file re-exports the provider, the scan may flag only the provider. Check which layouts wrap
  `{children}` in it. Move the DOM code into a leaf beside `{children}` or give the provider a `.native.tsx`
  variant that renders the children without the DOM code. For an analytics-only provider, that can be as
  simple as `({ children }) => <>{children}</>`. A package's own client
  component around `{children}` is not named here: it renders natively and re-mounts as a web island where its DOM code
  throws (its own finding says so).
* **The project's versions**: Next outside `>=16.4.5 <16.6`, or React below 19.3 (installed, not declared; Next
  before 16 is `✗ not supported`, the rest `! partial`: dev prints the same line and runs, build stops on such a Next), at the package.json line
  that sets it, with the upgrade command; when a workspace root's override pins React lower (`pnpm.overrides`,
  `overrides`, `resolutions`, `pnpm-workspace.yaml`), at that override. And two `@types/react` versions, the app's and
  the one a React package it depends on resolves (a workspace root's hoisted copy after only the app's was bumped):
  `next build`'s type check then rejects that package's components in the app's JSX.
* **Text made selectable** (`select-text`, `select-all`, `user-select: text | all`): page text is not selectable natively.
* **Motion features the shim does not play**: `onPan`, `onPanStart`, `onPanEnd` (entrances, `while*` presses,
  `whileInView` / `useInView`, staggered variants, `animate()` / `useAnimate()`, `repeat` / `repeatType` / `repeatDelay`
  and keyframes with `times` (spinners, pulses), per-key transitions, `controls.stop()`, exits, layout animations,
  `drag` and `useScroll` are native: Animations, below).
* **Platform gaps a real port met**: browser APIs the native runtime lacks (`getUserMedia` / `MediaRecorder` without
  `permissions.microphone`; `getUserMedia` with `video`, refused with or without the key: `<input type="file" capture>` /
  `@next-native/core/camera`; `navigator.contacts` in a web island; `window.navigation` beyond its traversal `navigate` event), skipped in a branch
  `isNative` / `platform === "web"` rules out; `beforeunload` handlers; name
  `autoComplete` tokens; AVIF pictures above 4096 px on a side (not an
  `<Image>` the optimizer serves); a web island's module that builds a file's URL from a template against a variable
  holding `import.meta.url` (not shipped with the web islands).

**Layouts where a whole-screen push fits** are a hint below the findings, never a finding (`--strict` ignores them;
`--json`: `pushScreen[]` with `file`, `line`, `element`, `suggest`, `reason`): a layout with at least two pages below it
whose markup around `{children}` scrolls with the page (a title, a back link, an intro above or below it, not beside it
in a flex row or column grid; no sticky or fixed box in it, the components it renders, or an outer layout) and that holds no client state of its own gets "add
`data-native-push="screen"` to this layout's element for a whole-screen native push", at that element's line; one whose
client components hold `useState` / `useReducer` / `useRef` / `useActionState` / `useOptimistic`, or that renders an
`<input>`, `<textarea>`, `<select>`, `<video>` or `<audio>`, is listed as kept with why (below: "Pushes under a
layout"). From the source alone it does not see a package's stateful component, a component around `{children}` that
draws markup of its own, or a global CSS class that makes a box sticky; the inspector judges the screen as drawn.

Supported things are not findings: vendor-prefixed properties beside a standard twin native knows (`-webkit-text-stroke`
has none: a finding), what has no effect on a phone in its browsers either (`scrollbar-gutter`, `-webkit-overflow-scrolling`,
at-rules Chrome does not know), queries that never match on a phone (`forced-colors`, `print`), guarded DOM uses (`typeof document`),
what native client components have (refs' geometry, observers, `document.cookie`…), `"use web"` files and files with a `.native` variant
(and what only they import), class names and APIs only
comments name, test and story files. `--all` lists those worth knowing (`"use web"` files, the packages that get
native shims). `--json` prints the report alone (`findings[]`: `file`, `line`, `area`, `what`, `status`,
`consequence`, `fix`, `source`, `more`; `area` is `css`, `html`, `dom`, `library` or `project`); `--strict` returns 1 for partial or unsupported findings and parts marked “not checked”. A folder that is not a Next app, or an app whose dependencies are not installed, is an error (exit
1), not a partial answer. The check writes nothing into the app (no `.next-native`, no caches) and works through a
symlinked path. What a check without a build cannot see: client components of a package that a server component
renders directly (they are known from Next's manifests), style objects built at run time, and class names built at
run time.
[`docs/COMPAT.md`](COMPAT.md) is the same knowledge as tables (✅ / 🟡 / ❌ per area), generated from the
same data. Its "Popular packages" table says, for 134 common
client packages (the leaders of each category: UI kits, tables, forms, charts, editors, icons, analytics), which render natively
and which become web islands and why: check a package's row before adding it.

## Dev sessions

`next-native dev` takes one or more targets: each platform word starts one, and the flags after it are its own.

```sh
npx next-native dev ios                       # a simulator
npx next-native dev ios android               # a simulator and an emulator
npx next-native dev ios --device android --device                # both phones
npx next-native dev ios --sim <udid> android --device R5CT12345  # a given simulator and an Android serial
```

One session runs one `next dev`, one companion per platform (each platform's client components are built for it),
and every target, in one process with one terminal log: next dev's lines are tagged `[next]`, each app's console and
native log lines with the device (`[iPhone 17 Pro]`, `[Pixel 9 Pro warn]`). Ctrl-C stops the servers (the apps and the
simulator keep running). `npx next-native logs --follow [--device ios|android|web|<device name>]` streams the
running session's log in another terminal, all of it or one target's (`web`: next dev); the dev terminal keeps the
whole stream. Agent commands (`inspect`, `tap`, `screenshot`, …) and `mcp` take `--device ios|android|<name>` to pick
the target of a session with several.

Speed. On the first visit to a route or while Next.js compiles it, the dev button shows a `Next.js compiling /todos…`
pill. For later waits, the path’s own result wins. A static path gets a ring on the button after 150 ms, until the
first content appears. A per-request path without a loading state gets a centre spinner. A new ID gets the ring if
all known paths on that route were static. One per-request result means a spinner for new IDs. With no results,
the app uses the spinner unless it knows about a static export or Cache Components. Code changes clear both path
and route history. The spinner also appears when the button is hidden or the Android dev menu or inspector is open.
In dev, `loading.tsx` arrives with the response.
The session compiles linked pages in the background once it is ready
(`prewarmed 31 routes in 48 s`, `--no-prewarm` turns it off; never while a device waits on next dev). A page nothing
links to is left until opened (a draft with a build error would make next dev 16.4 answer 500 for every page); a linked
page with a build error stops the prewarm and is named in the terminal. On Android the dev islands bundle reaches the
app as Hermes bytecode, compiled on the Mac (`islands as Hermes bytecode in 2 s`): the app no longer compiles megabytes
of JavaScript at each launch. Attaching the islands debugger (`chrome://inspect`, the session's
`islands (Hermes)` target) reloads them once as source, which Hermes needs to show a paused frame's variables;
`NN_DEV_BYTECODE=0` keeps source. Release builds are prebuilt and prefetched: judge speed on those.

Ports. `next dev`: when this app's next dev is already running (another terminal, `npm run dev`), the session uses it
on its port (Next 16's `.next/dev/lock` says which process and port); else it starts one on `--port` (3000) or, when
something else holds that port (another project's next dev), on the next free one, and says so. The companion takes
3101 or the next free port (a second session, another app, gets its own), the Android islands debugger the next one.
When the next dev the session uses stops (you quit the one it reused, or it crashed), the session says so in one line
and starts its own on the same port; Ctrl-C stops that one with the session. A dev build that cannot reach next dev
says why on the page and in the dev button's panel, with the fix: "next dev at http://localhost:3000 is not running.
Start it with npx next-native dev ios (or npm run dev)", or, on an iPhone that gets no answer at all, that it cannot
reach the Mac (the same Wi-Fi? Local Network access?). Release builds name the fix too: a server on the local network
(a LAN address, `.local`, a bare name) that the app may not reach ("This app may not use the local network…": allow it
in Settings › Privacy & Security › Local Network), a server that does not answer (`next start -H 0.0.0.0` after `next
build`), Android plain HTTP to a host missing from `android.cleartextHosts`, and a server running another deployment
than the app can adopt (both ids named). `next-native build ios|android` warns when the server at `serverUrl` runs
another deployment or next dev.

With next-native as a linked checkout (`link`, this repository), a long session follows the checkout: when its CLI,
compiler or runtime JavaScript changes (a pull, a merge), the session restarts itself (servers and apps reconnect on
the same ports), so the compiler it runs and the runtime it serves stay the same version; native sources rebuild the
shell as before. An installed package never restarts (`NN_DEV_RESTART=0` turns it off for a checkout).

When dev or Go prints “Page routes changed”, stop with Ctrl-C and repeat the same command.
Editing a page refreshes its content, but adding, moving or removing a page changes native routing.
See [config changes and stale shells](../packages/next-native/skill/next-native/references/cli-and-config.md)
and [release progress](../packages/next-native/skill/next-native/references/releases.md#build-messages).

A route's first visit can need a package's client component that the dev islands bundle does not have yet. next dev
compiles routes on demand, and its manifest names such a component only then: next-intl's `Link` in a server
component, for example. The screen then shows its server content while the islands bundle rebuilds with the component (a few
seconds; the log says "a screen waits for …"), and mounts once, with it. An error ("unknown client module …") shows
only when that rebuild fails (with its build error) or when nothing names the module. The app keeps one cached dev
bundle per app directory: a session ignores one built by another copy of the app with the same id.

Restarting a session is quick when no client code changed: the companion keeps a record of the last islands build
(`.next-native/dev/islands.js.inputs.json`: every file it read, with its folder, mtime and size) and starts from that
bundle when none of them changed, so the app's launch does not wait for the islands build;
the build runs meanwhile, and an app gets the new bundle as after an edit if it came out different. An edit of a
server component, a page's text or its data keeps the record; an edited, added or deleted client module (or a package
update) builds again before the app loads, as before.

A new or deleted client module (a new `"use client"` file, a package component a route now names) goes into the
running islands build as a patch: the new modules' own DOM scan (modules the session has scanned before are not read
again), then one patch to the app; no bundle download, client state kept. A new module that needs a DOM (a chart)
becomes its web island the same way, then the web islands page rebuilds (a few seconds) and only that island loads
it. The build restarts, with the whole app's DOM scan, only when the change can move a web island the running build
already has: `"use web"` or a `.native` variant added or removed, a new DOM need in a module already loaded natively,
a deleted web island another module imports.

### When a component needs a browser

You can check for a browser method with `if (element.animate)` or use
`element.animate?.(frames)`. The runtime leaves those checks alone.
If a native element lacks a required method such as `element.animate(frames)`,
the runtime can identify the failed call. Review the entries in
`next-native.web-islands.json`. Remove an old entry after you verify that the
component works natively. Direct calls with a fixed method name give the compiler
the most information. An indirect call can still produce an ordinary JavaScript error.

## Recommended workflow

* **Every day:** the browser (`next dev`'s page is the same app) next to a simulator and/or an emulator:
  `npx next-native dev ios android`. Fast Refresh, server component edits and styles reach all of them at once.
* **Feel and performance:** the phones, `npx next-native dev ios --device android --device` (touch, scrolling,
  keyboard, a real GPU). Dev builds run unminified dev islands, the dev client and its button: judge speed on release
  builds.
* **Before shipping:** release builds on the phones, `npx next-native run ios --release --device` and
  `npx next-native run android --release --device`.

## Monorepos (Turborepo, pnpm, yarn, bun workspaces)

`next-native` finds the app itself: in `apps/<app>` (or any folder below it) it is that app; from the repository's root
(package.json `workspaces` or `pnpm-workspace.yaml`) it is the one workspace with a `next-native.config.json` (else the
one Next app), and it says which. With several, pass `--app <folder or package name>` (any command), or run it in the
app's folder. From the root, the command itself must be found: npm, yarn and bun workspaces hoist the app's
dependencies, so `npx next-native dev ios --app web` runs it; pnpm links next-native into the app only (at the root
`pnpm exec next-native` says "Command not found", and `npx next-native` would offer an unrelated package of that name
from the registry). With pnpm, run it through the app, `pnpm --filter web exec next-native dev ios` (or
`pnpm -C apps/web exec …`, or Turbo below), or add it at the root too (`"next-native"` in the root package.json's
devDependencies), after which `pnpm exec next-native dev ios --app web` finds the app. Internal packages (`packages/ui` with TypeScript
sources) work as in Next 16, which compiles workspace packages without `transpilePackages`. The native islands build
compiles them like the app's own files. `transpilePackages` is for an installed (`node_modules`, not a workspace)
package that ships TypeScript. The dependency on a next-native checkout: `"@next-native/core": "link:<path>"` (pnpm) or `"file:<path>"`.

Upgrading such an app from Next 15 (`@next/codemod upgrade`): the codemod installs with the package manager of the
app's `packageManager` field, else of the command that launched it, else of the nearest lockfile. Through `npx` that is
npm, whose `npm install` in `apps/web` (no lockfile of its own) fails on `workspace:*` dependencies. In a pnpm workspace
run it from the app's folder with pnpm, `pnpm dlx @next/codemod@latest upgrade 16.5 --skip-adoption`, or run only its
transforms (`npx @next/codemod@latest next-async-request-api .`, …) and upgrade with `pnpm --filter web add next@~16.5.0
react@^19.3 react-dom@^19.3`. Use the pnpm the root `packageManager` names (`corepack enable`): an older one on the
PATH (pnpm 7 in a `pnpm@9` workspace) cannot read the lockfile; `doctor` compares them. The codemod writes its
`@types/react` pin as `pnpm.overrides` in the app's package.json, where pnpm ignores it ("This will not take effect"):
move it to the root package.json, else a workspace package still on React 18's types gets two copies (its `tsup` /
`tsc` declaration build stops with TS2742 "cannot be named without a reference to …@types/react"). That is pnpm 9
and 10. pnpm 11 and later read overrides only from the root `pnpm-workspace.yaml`, and there the codemod writes them
to a new `apps/web/pnpm-workspace.yaml`, which makes the app its own workspace: its install fails on `workspace:*` and
the transforms never run. Delete that file, put the overrides under `overrides:` in the root `pnpm-workspace.yaml`,
`pnpm install` at the root and run the transforms by name
([existing-app guide](guides/existing-app.md#pnpm-11-and-later)). A workspace package
that is consumed built (`"main": "dist/…"`, novel's editor) must be built before `next-native dev` / `build` in the
app, as `turbo dev` would do through `dependsOn: ["^build"]`: `pnpm --filter <package> build` once (or run the session
through Turbo, below). Scripts that load the workspace's `.env` with dotenv-cli (create-t3-turbo: `"dev": "pnpm
with-env next dev"`, `"with-env": "dotenv -e ../../.env --"`) are honoured: next-native runs `next` itself and gives
`next dev` the files the app's `dev` script names with `dotenv -e` before `next dev`, `next build` (`build`, `run`,
`preview`, `publish`) the `build` script's, `next start` (`preview`) the `start` script's, as dotenv-cli does (a variable
already set wins unless `-o`; `${VAR}` references expanded); dotenv-cli's `-c` cascade, another loader (dotenv-flow,
`env-cmd`, a shell `source`) is not read: export the variables or keep an `.env` in the app's folder. `withNextNative` gives Turbopack
no extra root for a next-native installed in the workspace's `node_modules` (it is inside Turbopack's root, the
workspace's: before, Next 16.4 printed "Invalid Turbopack additional root … overlaps the project root" at every start and
build, a warning: `next dev` and `next build` went on), only for one linked from outside it.

Turborepo: give the app a script and the task a persistent, uncached entry:

```jsonc
// apps/web/package.json
{ "scripts": { "dev": "next dev", "dev:native": "next-native dev ios android" } }
// turbo.json
{ "tasks": { "dev": { "cache": false, "persistent": true }, "dev:native": { "cache": false, "persistent": true } } }
```

`npx turbo run dev:native --filter web` (or `turbo dev:native`) runs the session in Turbo's TUI: it reads no stdin, its
log is plain text when Turbo pipes it (FORCE_COLOR keeps colors), and Ctrl-C in Turbo stops it with everything it
started. Do not run the app's `dev` task next to it on the same app: next-native dev starts (or reuses) next dev itself.

The workflow: **`dev` while you write, `preview` before you ship**, then `build` / `publish`. `dev` runs `next dev`'s
pages, its unminified dev bundle and debug payloads; on a phone that costs seconds at launch (a budget Android phone (Redmi 15C): about 8 s to
the home page's client components). `preview ios|android` shows what users get: it
runs `next build` (next.config must be wrapped in `withNextNative`, which publishes the deployment the app adopts; it
stops with the fix otherwise), `next start` on a free port from 3030 (`--port`), and installs a **release** app served
by this Mac for this build only (the simulator and Android through `localhost`, with `adb reverse`; an iPhone through
the Mac's LAN address, configurable with `preview ios --device --host <name-or-IPv4>`) under its own id,
`<bundleId>.preview` named "<name> (preview)", beside the dev build.
`next-native.config.json` is not touched. Its logs and errors stream in the terminal (the app's console, the runtime's
warnings, `next start`'s errors); Ctrl-C stops the server, the app stays installed. Outputs: `.next-native/preview/`.

## What a release build embeds

A release without `serverUrl` embeds every static page by default. With a server, the
default includes the prerendered launch page, 404, loading states and static shells.
Links can prefetch content from the server. If a tap beats the prefetch, the route can
show its embedded `loading.tsx` while it waits.

A page streams as the server sends it, on both platforms: its `loading.tsx` and Suspense
fallbacks show from the first rows and each boundary fills in as it resolves,
and no request has an idle timeout, as in Chrome (README "AI chat screens"). Pages are cached as Next's client router caches them, in dev too: a dynamic page loads on
every navigation unless next.config sets `experimental: { staleTimes: { dynamic: 30 } }` (or the page exports
`unstable_dynamicStaleTime`), which reuses a page loaded in the last 30 s with no request and no loading state;
prefetches last cacheLife's `stale` (`staleTimes.static`, 5 min by default); `refresh()`, `revalidatePath`,
`revalidateTag`, `updateTag` in a Server Action and `router.refresh()` clear it. Choose [which pages to bake](../packages/next-native/skill/next-native/references/releases.md#builds)
in `next-native.config.json`.

The build lists embedded pages and asset sizes. Referenced `public/` files ship at full size.
Resize large source images before shipping. Unbundled images can use the HTTP cache.

**Files without a server.** With the default offline bake, the compiler also scans client JavaScript
and web island chunks for computed media paths and static image imports. It stores referenced
static GET responses separately so a handler, its child routes and nearby public assets can coexist.
Open a text file in a document sheet, use `<a download>` to share a file, or read it from native
client code with `fetch`. See [bundled files](../packages/next-native/skill/next-native/references/client-only.md#bundled-files).

**Hosted apps offline.** An unembedded launch route can reuse a complete public response
to an anonymous request for that deployment and route within its cache deadline. An unsupported
`Vary` field prevents saving the response. A cookie change invalidates saved and
pending copies, even on another route. Private launches need the network. Without a usable
page the app shows “Could not load …” and “Try again”. It retries after 2, 5, 15 and 30 seconds,
then every minute while visible. On Android, tapping “Try again” during a stalled launch starts
a replacement request and ignores the superseded answer. See [offline launch rules](../packages/next-native/skill/next-native/references/releases.md#offline-launch).

**Client state in the first frame.** Embedded pages have no server HTML for Client Components.
The first draw can precede their mount. Android briefly waits for client work and can extend
that wait for a committed layout. See [launch timing](../packages/next-native/skill/next-native/references/app-shell.md#splash-screen).
For non-sensitive local state you can opt into showing the last render until the next commit.

```jsonc
{ "launchSnapshot": true }   // the launch route's client components: their last render in the first frame, replaced by their first commit
```

The first commit replaces the kept render in place; entrance animations continue rather than play twice. Until JS runs
the kept elements do not respond to taps, as server-rendered content around an island before its JS. With it turned on,
numbers show in the first frame (132 ms on an iPhone 17 Pro vs 176 ms without; UIKit baseline 134 ms).

* **When to use it.** Leave this off for sensitive client UI. The launch route's content is client state that is usually the same at the next launch (totals, a
  list kept on the device). Leave it off when that content changes on its own between launches (a clock, a feed): a
  stale frame for ~50 ms is worse than an empty one there.
* **What is stored.** One file, `Caches/next-native/launch-snapshot` (iOS; Android `cacheDir/next-native/`): the
  deployment's key, the route and, per top-level island of the launch route, its element tree (tags, props, texts).
  Event handlers, `autoFocus` and a password field's value are left out; overlays, dialogs and toasters too, and an
  island with media, a frame, a web island or server children keeps nothing. Only the launch route is kept, never
  another screen: a sign-in or key-entry form on its own route never reaches the file. The texts are what the screen
  showed, so whatever the page renders (a balance) is on disk as it is in your app's own storage; the Caches folder
  is not in iCloud / device backups, and the OS may clear it. An island that must never be kept can render a `<video>`
  / `<canvas>`, or move the content off the launch route.
* **When it is written.** 5 s after the launch screen's islands mount, when the app stops being active (iOS: the app
  switcher, from which a swipe ends the app without a background transition; Control Center, a system alert) and when
  it goes to the background (Android: `onPause` / `onStop`). If the launch screen shows another route then (a tab, a
  pushed or presented page; Android: a tab or a pushed page, which are screens of their own, while a page under a route
  sheet stays live and is kept), the file is deleted instead: the launch page is parked and not re-rendered there, so
  its render may be older than the app's state; the next launch shows the plain first frame and keeps again 5 s later.
* **When it is not shown.** A launch into another route, on another deployment (an OTA update, a new build), or without
  a file. Not covered: a crash (or a debugger kill) right after the state changed on the launch route, before any of
  the moments above: the next first frame shows the previous render until the islands mount (~50–90 ms).
* **Appearance and text size** are not stored: the kept elements are styled at launch, so dark mode and Dynamic Type
  changes since the last session apply to the first frame.

**Web APIs the islands bundle carries.** A release build leaves out IndexedDB, the Origin Private File System, `WebSocket`,
`EventSource`, `BroadcastChannel`, geolocation, device motion, the contact picker, WebAuthn (`navigator.credentials`), the microphone recorder
(`getUserMedia` / `MediaRecorder`) and Web Audio's level meter (`AudioContext`, `AnalyserNode`: kept only when code
names `createMediaStreamSource` / `MediaStreamAudioSourceNode`) when no bundled code (the app's or a package's) names
them: Dexie names `indexedDB`, `addEventListener("devicemotion", …)` names motion (a string counts, a comment does
not). The scripts of the server markup count through their source: the file that renders an inline `<script>` or a
`next/script`, and the app files it imports. The build prints what it left out (`examples/shop`: all of them, 67 KB of
its 694 KB islands bundle). Code that reaches one through a name from data (`globalThis[name]`), a `src` script, a script
whose text comes from a package, or code evaluated at run time gets an error naming the API and the fix; keep it with
`"islands": { "webApis": ["IndexedDB"] }` (or `"all"`) in next-native.config.json.

**Version skew.** An installed app runs the client components of the deployment it runs. Updates by deployment
(below; iOS and Android) keep it that way: a page the server rendered for another deployment is never shown with the app's
code. The page keeps what it shows and the app adopts that deployment: at once in the launch or resume window, else at
the next cold launch, or when the user accepts the update prompt. That needs the
deployment published: wrap next.config in `withNextNative` (the build warns otherwise; without it every page the app
takes from the server shows an error after a redeploy). See [deployment and rollback rules](#updates-by-deployment-ota).

## Fast Refresh

`dev` builds client components with Rolldown's dev engine and pushes every save to the shell as a patch, which React
Fast Refresh applies in the running app: component state survives, as on the web. An edit that changes a component's
hooks remounts that component; a file that exports anything besides components (a helper, `cva` variants, a `useX`
hook beside its provider) re-runs with the client components that import it. When a server component also renders
that file directly, Next reloads the page on the web; `dev` still applies the change in place, state kept. All client components
reload only when nothing that has run imports the file (a server component renders it, and its other importers sit
behind `lazy()` / `next/dynamic` and have not loaded). Syntax errors, imports that do not resolve and runtime errors
show the error overlay until the next good save, which applies as a patch (a full reload of the client components when other
files were saved while a missing package broke the build). Adding the app's first Server Action needs no restart.
Server components reload through Next's RSC refetch. The fix of a client component's render error leaves the
`error.tsx` / global-error it showed (the screen renders again, as `reset()`). A `.env*` save reaches client
components: a changed `NEXT_PUBLIC_*` value rebuilds the whole islands bundle (tens of seconds on a large app),
server-only values build nothing; a new or removed export of a `"use server"` module rebuilds 300 ms after the save.
Client code keeps the session's next.config `env` / defines until
`next-native dev` restarts, and after next dev restarts itself (a next.config save) CSS edits can stop reaching the
device: restart `next-native dev`.

## Errors in dev

A build error, a server component's error and an error thrown by a client component open **Next's own error overlay**
over the app, in a web view that loads the route from `next dev` (title, file, code frame, call stack, copy, paging, as
in a mobile browser, in the app's light or dark scheme). Errors thrown by client components in the app's JS runtime
are reported to that page, so they appear in Next's list too (their frames point at the islands bundle). The overlay
closes by itself once the error is fixed, and the screen renders again (a page that shows no dialog within 10 s of
Next's dev client loading lets it go). A server component's error that an `error.tsx` catches opens the dialog too,
without a code frame (Chrome shows only the badge). Close it with ✕ or a swipe down (and back on
Android); the floating dev button (next-native's mark; a drag moves it to any corner) turns red and keeps the error in its menu, and a tap
on it there reopens the overlay. The button's badge also counts the screen's web islands; its menu lists them with why and
has Highlight, Inspect, Reload and FPS + JS. While a launch waits for `next dev`'s first rows its mark draws itself. Release
builds contain none of this. With `dev ios --device`, the phone loads pages from the Mac's LAN address, and `next dev` serves its overlay
resources only to allowed origins. When the CLI starts `next dev`, `withNextNative` adds the selected host to
`allowedDevOrigins`. If you start Next separately or omit the wrapper, include that host in `allowedDevOrigins` yourself.

## Errors in release builds

As on the web: an error thrown by a client component with an `error.tsx` above it shows that `error.tsx`; without one,
the app's `app/global-error.js` replaces the page (its `error` prop is the value thrown, `reset()` renders the page
again), and an app without one (or whose global-error throws) shows Next's default "This page couldn’t load" with
Reload and Back. An error from a native gap (a DOM API in a native client component, a client module older builds lack) leaves
only that component empty and logs `[island <file>]`.

## Analytics and monitoring SDKs

Import and start them where your app does: in **`instrumentation-client.ts`** (Next's place for them: it runs after the
document loaded, before hydration), or in your own analytics module that a provider in the root layout or any client
component imports. **Known SDK packages see a browser window wherever they are imported**: mixpanel-browser, posthog-js /
`@posthog/*`, `@amplitude/*`, `@segment/*`, `@sentry/*`, `@datadog/*`, `@vercel/analytics` /
`speed-insights`, `@fullstory/*`, Hotjar, GTM / GA (`react-gtm-module`, `react-ga4`), Clarity, Plausible,
Heap, Smartlook, Intercom, OpenReplay, GrowthBook, Statsig, LaunchDarkly, Flagsmith, Optimizely, RudderStack,
mParticle, Bugsnag, Rollbar, Highlight, Elastic APM, New Relic, Honeybadger, Grafana Faro, OpenTelemetry, web-vitals,
Logtail, Customer.io, AppSignal, Raygun, TrackJS, BotID, HyperDX, Splunk RUM, June, Snowplow, Countly, Aptabase, Matomo,
Firebase Analytics, Fathom (the list: `compiler/instrumentation.ts` `BROWSER_SDKS`). Another package (your company's
own SDK) gets the same with `"dom": { "browser": ["@acme/analytics"] }` in next-native.config.json, also when it is
installed as a link (an npm workspace, a `file:` dependency, `npm link`); the build warns about an entry no module in
the islands bundle belongs to. LogRocket is not on the list: it reads DOM interfaces (`HTMLScriptElement`) as it loads,
so a component that imports it is a web island. By default every module
`instrumentation-client.ts` imports, directly or through packages, sees one too. Use `dom.browser` with
a leading `!` to opt a package or local file out (see [When something breaks](#when-something-breaks)). In those modules `window.document` /
`self.document` / `globalThis.document` and a bare `document` are the runtime's document with `readyState`
`"complete"` (DOMContentLoaded and load already fired, so an SDK waiting for them starts at once), `visibilityState`,
`cookie`, `title`, `referrer` (`""`), `location` / `URL`; `navigator.sendBeacon`, `new Image()` beacons, `fetch`, XHR,
`localStorage` and `PerformanceObserver` (no entry types: native screens have no paint or navigation timings) are the
islands' own. A `<script>` the SDK adds to `<head>` / `<body>` is fetched and run (a loader, a lazily loaded
extension, Segment's destinations); other elements it creates (`iframe`, `form`, `template`…) are inert (a dev warning
names each once). An SDK package's DOM uses never make the component that imports it a web island: the provider and the
page stay native, and `usePostHog()` / `mixpanel.track()` in any component is the one instance. A module the file
imports that a client component imports too is one module; one of the app's own modules keeps its DOM uses for the
component as before (a component that calls its canvas helper is a web island). A module's own top-level `window` /
`document` / `self` / `globalThis` (an import, a `const`, a function) keep theirs. Client components themselves and
other packages (UI libraries) keep no `document`: their DOM tests take the no-DOM path.

```ts
// instrumentation-client.ts
import posthog from "posthog-js";
import * as Sentry from "@sentry/nextjs";
posthog.init(process.env.NEXT_PUBLIC_POSTHOG_KEY!, { api_host: "https://eu.i.posthog.com" });
Sentry.init({ dsn: process.env.NEXT_PUBLIC_SENTRY_DSN, tracesSampleRate: 0.1 });
```

Measured with each SDK's npm package started as its docs say, its requests caught by a local server (iOS simulator and
Android emulator dev builds, and the release bundle in JavaScriptCore):

| SDK | Events sent | Not natively |
|---|---|---|
| mixpanel-browser 2.87 | `track`, `identify` / people | autocapture (logs "missing required DOM APIs"), session recording (records nothing) |
| posthog-js 1.457 | `capture`, `identify`, `$pageview` | session recording, heatmaps, toolbar, surveys' DOM (nothing to record or draw) |
| @sentry/nextjs 11 (client) | errors (window `error` / `unhandledrejection`, `captureException` / `captureMessage`), traces | Replay (nothing to record), web vitals |
| @vercel/analytics 2 | page views, `track()` | |
| @amplitude/analytics-browser 2.52 | `track`, `identify` | autocapture of DOM clicks, Session Replay plugin |
| @segment/analytics-next 1.84 | `track` / `page` / `identify` (destinations loaded from Segment's CDN run as scripts) | destinations that need a DOM |
| @datadog/browser-rum 7 | views, actions, errors (flushed every 30 s, as in a browser) | Session Replay (no `Worker`: logs "failed to start"), resource / long-task timings |
| Google tag (gtag.js, `@next/third-parties/google`) | none: gtag.js loads and takes its commands but sends no hit (open gap); send GA4 events from your server with the Measurement Protocol, or use Firebase Analytics' native SDK | everything |
| @fullstory/browser 2 | none: FullStory is session recording (its `fs.js` records the DOM) | everything |

Session replay, heatmaps and DOM autocapture record a DOM: natively there is none, so they record nothing (they fail
soft: a warning, no crash). Their `document` / `window` listeners of native UI events (taps, keys, focus, the page's
scroll, `click`, `pointer*`, `touch*`, `input` / `change` / `submit`…) are inert, with a dev warning per type: those
events' targets are the runtime's elements, not a DOM's (Mixpanel's recorder and Amplitude's autocapture threw on them
per scroll / tap). Lifecycle listeners (`visibilitychange`, `pagehide`, `online`, the window's `focus` / `blur`,
`error`, `unhandledrejection`) hear their events. The app's screens are UIKit / Android views, which the vendors' **native** SDKs record:
see Session replay below. A throw while instrumentation-client loads is logged (`instrumentation-client threw while
loading`) and the client components still start; a later throw from it (a timer, a rejected promise) is an uncaught
error as anywhere else: it reaches the window's `error` / `unhandledrejection` listeners (an SDK's handler), else the
dev button's issues and the log, never a blank screen.

### Session replay

Events from the vendor's web SDK (above); replay from the vendor's native iOS / Android SDK, which records the app's
UIKit and Android views. Wrap the native SDK in a package with native code ([Packages with native code](#packages-with-native-code)):
a module that starts it with replay on and takes the web SDK's distinct id, so events and recordings join one person.
Proven with PostHog (posthog-ios 4.2 + posthog-android 4.2):

```js
// the package's index.js: posthog-js keeps the events, the native SDK records the screens under the same id
import { callNative, hasNative } from "@next-native/core/platform";
export async function startNativeReplay(posthog, { apiKey, host }) {
  if (!hasNative("PostHogNative")) return null; // a browser: posthog-js records the DOM itself
  await callNative("PostHogNative", "setup", apiKey, host);        // sessionReplay = true, maskAllTextInputs = true
  await callNative("PostHogNative", "identify", posthog.get_distinct_id());
  return callNative("PostHogNative", "sessionId");
}
// instrumentation-client.ts: posthog.init(…); startNativeReplay(posthog, { apiKey, host });
```

Both SDKs record in screenshot mode, so everything drawn is in the recording: text (TextKit / the Android text
renderer), gradients, `backdrop-filter` glass, SVG. Text inputs (`<input>`, `<textarea>`: UITextField / EditText) are
masked as black boxes. Masking anything else needs the SDK's marker on the native view, which app code can't set
yet (a glue package's job: the report's proposal). PostHog doesn't publish posthog-ios as an xcframework, so the
package builds and pins one (`build-xcframework.sh`); posthog-android and its 22 jars are pinned with
`maven-closure.py`. Not measured: wireframe mode (text as nodes, not pixels), which walks known view classes, so
TextKit text and glass, drawn by next-native's own views, may come out as plain boxes; and web islands' contents.

## Physical iPhone

With no `ios.teamId`, device builds and `doctor` sign with the team that has registered devices (from the
provisioning profiles Xcode downloaded; the team that registers the target phone first), else the first local signing
identity's. Without a connected iPhone, `doctor` shows signing problems as information ("only needed for a real
iPhone"), not failures: simulators need no signing. `doctor`'s signing check builds its probe with the app's
entitlements (Push, App Groups of extension targets…), so a profile that lacks one fails it. To choose the team, set
it in `next-native.config.json`:

```json
{ "ios": { "bundleId": "dev.nextnative.demo", "teamId": "ABCDE12345" } }
```

Device builds go through a generated Xcode project in `.next-native/ios/xcode/`. They use automatic
signing with `-allowProvisioningUpdates -allowProvisioningDeviceRegistration`, so the first build
registers the phone with the team. The app is then installed and launched with `devicectl`. The phone
must be unlocked and have Developer Mode on. If the team is a personal team, you also have to trust
the developer on the phone once. The CLI prints the fix for each of these failures. A paired phone whose connection
went down while it slept (devicectl lists it `tunnelState: disconnected`) is woken by `dev` / `build` / `doctor`
(the named phone, else the cabled one, else the only paired one) instead of "no connected iOS device"
(checked with a mock devicectl, not yet on a phone).

With both Ethernet and Wi-Fi active, `dev ios --device` and `preview ios --device` use the Mac's Bonjour name
when available. The iPhone resolves it on its own network. If the network blocks Bonjour or you need a specific
interface, pass the Mac's hostname or IPv4 address on the phone's network, without a scheme or port.

```sh
npx next-native dev ios --device --host 192.0.2.64
npx next-native preview ios --device --host 192.0.2.64
```

`dev ios --device` reaches the Mac over the LAN. `next dev` listens on `0.0.0.0`, and the shell gets
`NN_DEV_SERVER` / `NN_COMPANION` with the Mac's Wi-Fi/Ethernet address as launch environment
(`devicectl --environment-variables`). They are not passed as `-NNDevServer` arguments: devicectl
reads those as its own flags. The dev shell remembers the servers in UserDefaults. The phone and the
Mac must be on the same network. On the first connection iOS asks for Local Network access. Requests
fail ("offline") until it is granted; answering the prompt makes the shell reconnect and load at once.
No deep link re-points a dev build at another server (a web page could): `next-native dev` sets it. (Android: the
`NN_DEV_SERVER` / `NN_COMPANION` extras count only on a launch that is neither `VIEW` nor `BROWSABLE`: a Chrome
`intent:` link carries extras through the deep-link filter.)

## Physical Android

`npx next-native dev android --device` runs on the one Android phone online (`--device <serial|model>` picks one of
several; an emulator next to it is ignored). Once per phone:

1. **Developer options:** Settings › About phone › tap *Build number* seven times (Xiaomi: *OS version*).
2. **USB debugging:** Settings › System › Developer options › *USB debugging* on. Connect the cable; the phone asks
   *Allow USB debugging?* for this Mac's key: tick *Always allow from this computer*, then *Allow*. `adb devices` shows
   the phone as `device` (`unauthorized` = the prompt is still waiting; `doctor` and `dev` say so).
3. **Xiaomi / Redmi / POCO (MIUI, HyperOS):** Developer options › *Install via USB* on (it asks for a Mi account and,
   on some models, a SIM), and *USB debugging (Security settings)* for taps from the Mac. Each install shows a prompt on
   the phone (*Install* within a few seconds, else the install fails with `INSTALL_FAILED_USER_RESTRICTED`); Play
   Protect may ask to scan the app (*Don't scan*, *Install anyway*). Other brands: no extra steps.

The phone reaches the Mac through `adb reverse`: the dev shell loads `http://localhost:<port>` and adb tunnels both
ports (next dev's and the companion's) over the cable, so no Wi-Fi, LAN address or firewall is involved. A phone that is
unplugged loses the reverse ports (the app says next dev is not reachable and names the fix); plug it in and rerun
`dev` (or `adb reverse tcp:3000 tcp:3000` and the companion's port). **Wi-Fi debugging** (Android 11+): Developer
options › *Wireless debugging* › *Pair device with pairing code*, then `adb pair <ip>:<port> <code>` and
`adb connect <ip>:<port>` on the Mac; the phone is then online as `<ip>:<port>` and `dev android --device <ip>:<port>`
works the same (`adb reverse` runs over the wireless connection too). Release builds: `npx next-native run android
--release --device` (signed with the debug key, or with the upload key once `android.signing` / `NN_KEYSTORE` is set,
which then needs `NN_KEYSTORE_PASS`; `build android --release --aab` for the store).

## Store releases

`npx next-native build ios --archive` makes the App Store archive and its `.ipa` (`--no-export`: the archive only;
`.next-native/ios/build/archive/`); `NN_KEYSTORE_PASS=… npx next-native build android --release --aab` the Play bundle
signed with your upload key (`"android": { "signing": { "keystore": "~/keys/upload.jks", "alias": "upload" } }`, or
`NN_KEYSTORE` / `NN_KEY_ALIAS`; passwords only from the environment). Every iOS build carries a privacy manifest (the
runtime's required-reason APIs merged with your `ios.privacy`) and `ITSAppUsesNonExemptEncryption` = false
(`ios.usesNonExemptEncryption`). The CLI never uploads. Accounts, keys, store records:
[docs/guides/store-release.md](guides/store-release.md).

## Forms and Server Actions

See [Enter and validation](../packages/next-native/skill/next-native/references/routes.md#enter-and-validation)
for the first submit button, buttonless forms, date pickers and explicit field traversal.

`<input>`, `<textarea>`, `<select>`, checkboxes and radios are native controls styled by the app's CSS
(`placeholder:`, `focus:`, `checked:`, `accent-color`, `appearance: none`, `field-sizing: content`). A
server component's `<form action={serverAction}>` posts the multipart body a browser without JavaScript
sends; an action that throws shows the nearest `error.tsx` above the form (else `global-error.js`), as
React's form action does in the browser (`error.digest` is not set: Next does not send it to such a post). In
client components, `useActionState`, `useFormStatus`, `useOptimistic` and direct calls go
through React's own Flight client with `Next-Action`, as in the browser. Actions need a server: the dev
server, `serverUrl` in `next-native.config.json`, or `-NNServerUrl <origin>` at launch (test builds only).

Constraint validation is the browser's: `required`, `pattern`, `min` / `max` / `step`, `minLength`, email / url / number
syntax block a submit with Chrome's message under the field, and `setCustomValidity()` (react-hook-form's
`shouldUseNativeValidation`, Conform, a message set in `onInvalid`), `validity`, `checkValidity()` /
`reportValidity()` on fields and forms, the `invalid` event and `:invalid` / `:user-invalid` behave as in Chrome.
On Android a focused field shows Chrome's dark focus ring unless your CSS removes it (`outline-none`), as Chrome on
Android does; iOS draws none on fields, as Safari.

## Long lists

For long lists, prefer a Server Component. In an eligible list of 64 or more rows, the renderer builds views
near the viewport. A Client Component still renders every row in JavaScript before native layout.

**When a list is a native virtual list.** Automatically: a container that lays its children out as one column of
blocks (block flow, or a column flex that does not wrap; not a grid, a row flex or a box that scrolls itself) with
64+ element rows, whatever their classes (zebra rows, section headers, mixed styles), as long as every kind of row is a
block in flow (one absolutely placed, sticky, inline or `display: contents` row keeps the list built, in a block or a
column flex container). Rows not built yet count as an estimate: their `contain-intrinsic-height` when the rows set one,
else the average of the rows measured so far. In block flow the margins between rows collapse as in a built list
(`my-4` paragraphs 16 px apart, not 32); the first row's top margin and the last row's bottom margin stay inside the
list instead of collapsing through its edges.

Set [the list option](../packages/next-native/skill/next-native/references/native-options.md#lists-and-refresh)
on the container directly around the mapped rows. The local attribute takes precedence over app config,
even when set to `auto`. Legacy list and row CSS applies only when both settings are absent. Only within
that fallback does `off` beat `on`. The CSS property `content-visibility: auto` keeps only its web meaning (before,
it opted rows in, so a toast library's `*[data-toast] { content-visibility: auto }` rule turned unrelated cards into
virtual lists). A list whose rows are not a column of blocks stays fully built, `on` or not: a grid, a row flex or a
column flex with `justify-content` (other than start), or a list with any row (every kind of row is checked, not the
first alone) absolutely placed, fixed or sticky, floated, inline or inline-block, moved by `order` or grown by
`flex-grow` (`flex-1`). So a long list with one absolutely placed overlay among its children is fully built: put the
overlay on a wrapper around the list to keep the list virtual. Vertical margins between block rows collapse. Margins between flex items add up.
For a consistent separation, use `gap` on a flex column or apply a margin to one side of each row.

In dev the log says which lists became virtual and why (`ul.feed: 120 rows -> native virtual
list (64+ rows)`, prefixed by the route: `/orders: ul.feed: …`), which ones an `off` kept built, and when an `on`
could not apply. `inspect` shows the same per element (`native.virtualList`: rows, built, reason, or `kept`).

**Finding server rows.** Virtual layout and deferred parsing are separate decisions. A list can use virtual
layout even when the parser has read every row. The parser can defer a long list of static rows when at least
90% have the same tag and classes. For rows containing `input`, `textarea`, `select` or `option`
elements, both native runtimes keep the elements for the entire list so that form submission,
validation and edits include offscreen fields. Layout can still reuse row boxes. Large forms
therefore need more memory than lists of static text.

* `querySelectorAll("li")` sees only built rows in a server list with deferred elements. With the whole list below the viewport, a
  query can return all 63 rows, then zero when you add a 64th. The result can change as you scroll.
* `document.getElementById("item-61")` and `document.querySelector("#item-61")` can build a row that
  the parser already read. They can return `null` if it deferred the row. A link to `#item-61` can also find
  a deferred row, because fragment navigation searches those rows.
* For a count, use the data that produced the list. If a library must find **every** row before the first
  scroll, set `data-native-virtual-list="off"` on the container. Use `on` for an eligible column of 2+ rows
  or `auto` for the 64-row threshold. Each overrides `virtualList` in `next-native.config.json` (same choices).
  Test startup time and memory with the longest list you expect.
* Tab and Shift-Tab look ahead for controls in deferred server rows. Check both directions through
  radio groups, nested scrollers and validation errors. The rows a selector returns can still differ
  from the rows keyboard navigation can reach.

**Measuring rows.** With a reference to a row or one of its children, a geometry read such as
`getBoundingClientRect()` or `offsetTop` can build the row and measure rows above it. The same applies to
`scrollIntoView()`, a scroll to a position and rows within an `IntersectionObserver` root margin.

The work of one call is bounded (fixed limits, not configurable): it measures at most **128** rows not measured yet; the
rows past them keep their estimate, and the next call goes on from there. So a read or a scroll within the first ~128
rows below what was measured is exact, and `scrollTo` to the bottom of 10,000 rows costs about what 128 rows cost
(iOS simulator 0.12-0.15 s for rich rows, the emulator 50-70 ms; before this bound 8-9 s, and Android ran out of memory at 10,000), landing within a few px of
Chrome when the rows are alike. A script that reads every row in order (a scroll spy, a masonry pass) gets Chrome's
numbers at linear cost; rows a script asked about stay built until the task ends, at most **32** of them (the earliest
freed first). Still estimates until the rows are measured: the list's own height (so the page's `scrollHeight`), the
places of rows more than 128 rows past the last measured one, in an `IntersectionObserver` entry the
`boundingClientRect` of a row far outside the root, and a row whose content changed while it was not built. A client list whose rows each
read their own rect while mounting builds every row once (as many as a built list; the rows are freed as it goes).

Use the [Rows meter](../packages/next-native/skill/next-native/references/debugging.md#performance-meters)
to compare built and total rows. It includes overscan. Measure client rendering and live updates separately.

For big or unbounded data, use infinite scroll: an `IntersectionObserver` sentinel that calls a Server Action
returning server-rendered rows (first choice), or `useSWRInfinite` rendering rows in the client. Both work natively
and stay virtual as they grow (on iOS so does a block scroll box whose own children are 24 or more rows with a height in px, e.g.
`h-12`). No JS virtualizer is needed. Use `useDeferredValue` (or a transition) for lists that
update on every keystroke. Structural selectors on an ancestor (`[li:last-child_&]:border-b-0`, `group-odd/row:`,
`in-[li:first-child]:`, `li:nth-child(even) .x`) follow a keyed reorder, insert or removal, as in Chrome.
Patterns and limits: `skill/next-native/references/writing-code.md`, "Long lists".

## AI chat screens

A streamed AI chat (ai-sdk `useChat`, shadcn chat blocks, use-stick-to-bottom) works unchanged: the message list
(`flex-1 min-h-0 overflow-y-auto`) follows the streamed reply until the reader scrolls up, the "scroll to bottom" button
appears, and the composer stays above the keyboard, natively or in a web island; the demo's `/chat-lab` streams fake
tokens from a Route Handler (no AI provider; `?pause=<s>` adds a silence halfway, as a reasoning model's). Keep the
composer's input state next to its field, and render replies as paragraphs (each token re-lays out the growing
paragraph). Requests wait as Chrome's do: a reply that pauses for
minutes between tokens, a Server Action or a Suspense boundary that answers late, a long poll do not time out (no idle
timeout on `fetch`, navigations, Server Actions, images and web islands' assets; connecting is bounded by TCP only, as
in Chrome).

For a native chat app's feel, with web code Chrome and Safari honour too:
`overscroll-y-contain` on the message list (a drag on it never moves the header and the composer; on iOS the list
bounces also while it fits, so a drag still pulls the keyboard) and `overscroll-y-none` on `<html>`; Return as a newline
on touch screens (send on Enter only under `matchMedia("(pointer: fine)")`); `field-sizing-content max-h-40` on the
textarea (it grows line by line, then scrolls inside, the caret's line in view, both platforms); a `ResizeObserver` on
the list that adds the list's height change to its `scrollTop` (the content rides up with the composer when the keyboard
opens, also scrolled away from the end); `data-native-haptic="light"` on Send; Radix `ContextMenu` for a long-press Copy menu.

## Animations: CSS, Motion, Lottie

Your CSS and animation libraries play natively, on the UI thread where they can (limits: `docs/LIMITS.md`, COMPAT):

* **Scroll-driven CSS**: `animation-timeline: scroll()` and `view()`, `view-timeline` (`-name`, `-axis`, `-inset`),
  `timeline-scope` (`none`, `all`, names), the ranges `cover`, `contain`, `entry`, `exit`, `entry-crossing`,
  `exit-crossing` in `animation-range` and in keyframe selectors (`@keyframes k { entry 0% {…} exit 100% {…} }`):
  a "reveal when it enters the screen" card needs no IntersectionObserver.
  Not yet: vertical / right-to-left scroll axes, `animation-delay` on a scroll timeline, layout properties (width,
  inset) in such keyframes, an `overflow: hidden` box as the scroller, an inline (`<span>`) subject.
* **Reveals on scroll.** For a class or attribute change, both hosts use selector dependencies
  to find affected elements. They can skip layout for local opacity, transform and filter updates.
  Geometry reads can force a flush. Suspended paint loops sample the current time on reveal.
  See [style updates on scroll](../packages/next-native/skill/next-native/references/styling.md#style-updates-on-scroll).
* **SVG effects on Android.** Repeated draws can reuse static filter layers. Normal `feBlend`
  preserves rounding at discrete component transfer thresholds. Compare text with matching fonts
  when checking [rendering differences](LIMITS.md#rendering-css).
* **SVG draw-ins**: an SVG shape's `stroke-dashoffset` animation (one `@keyframes` or transition, its only animated
  property, the shape with a dash array) is played by the drawing itself (iOS Core Animation, Android at vsync), no
  per-frame restyle, also one that starts at the shape's own value (a to-only draw-in, a marching dash from 0); one set
  on a `<g>` or on the `<svg>` element itself (its shapes inherit it; `transition-colors` on an icon), `stroke-dasharray`
  spinners and several properties run per frame, one document flush each (`docs/LIMITS.md`).
* **Motion** (`motion/react`, `framer-motion`): a shim plays entrances, `while*`, variants, `animate()`, exits and
  layout animations natively. `useScroll()` (the page, a `container`, `target` + `offset`, `axis`) through
  number-range `useTransform` (`clamp`, `ease`; strings of one unit: px, %, vw, vh, deg, turn) and `useSpring` into a
  motion element's `x` / `y` / `scale` / `scaleX` / `scaleY` / `opacity` / `rotate` is drawn on the UI thread from the
  scroller, no React render per scroll, beside the element's other transforms and through iOS's overscroll; a function `useTransform`,
  `useMotionTemplate`, `useVelocity`, colours and mixed units run in JS per scroll event, and `getBoundingClientRect`
  sees the element's CSS place (taps land where it is drawn). `drag` (`"x"`, `"y"`, `true`), `dragConstraints`, `dragElastic`,
  `dragMomentum`, `dragTransition`, `dragSnapToOrigin`, `dragDirectionLock`, `whileDrag`, the `onDrag…` callbacks and
  `useDragControls()` run natively with Motion's release velocity (a swipe-to-dismiss photo;
  an axis a state animates too, a sheet's `initial` / `animate` / `exit` `y`,
  is one value with the drag, as in Motion: a drag starts from what is shown and leaves it there, a later state change
  animates from there, a `%` value is its px of the element's box;
  an `onDragEnd` that animates the element, a sheet closed on release, starts where the finger let go, at its
  velocity). **For sheets use the Drawer**
  (shadcn's, on Base UI or vaul): it is the system's bottom sheet (its drag, flick and detents, the keyboard), where a
  hand-made Motion sheet only imitates one; `Reorder.Group` / `Reorder.Item` drag to re-order: the recommended way for
  every drag-to-reorder UI (list, strip, grid, grip, server rows with a client `Reorder`; `docs/guides/reorder.md`), where
  `@dnd-kit/*`, `react-dnd` and `@hello-pangea/dnd` run as web islands and feel less smooth; not `dragPropagation`,
  a `%` value in `style` of a dragged axis or `onPan…` (`check` names `onPan…`).
* **Lottie**: `lottie-react` (2.x, 3.x), `@lottiefiles/dotlottie-react`, `react-lottie`,
  `@lottiefiles/react-lottie-player`, `lottie.loadAnimation` and `new DotLottie` run unchanged on lottie-ios /
  lottie-android: the islands bundle maps `lottie-web` and `@lottiefiles/dotlottie-web` to the native player. It is
  linked only into apps whose package.json dependencies reach an engine at any depth (dependencies, optional and peer
  dependencies, through workspace links: a workspace `@acme/ui` → lottie-react → lottie-web too; iOS +1.6 MB
  executable, Android +142 KB dex). Segments queued while looping
  (`playSegments([[0, 60], [60, 120]], true)`, `playSegments` during a loop) play in turn at the wrap, as lottie-web's.
  No expressions, text-layer updates, audio layers or renderer DOM. **Rive** (`@rive-app/react-canvas`) stays
  a web island: self-host its wasm (`RuntimeLoader.setWasmUrl`).
* **glimm** (`glimm/next`, `glimm/react` under `<GlimmProvider>`): TransitionLink, `useTransitionRouter` and
  InterceptLinks navigations play glimm's band natively (Metal; AGSL on Android 13+, a cross-fade before); in-page
  anchors scroll without a band; a file that imports `GlimmScope` is a web island.

## shadcn/ui on Base UI

Use shadcn with Base UI (`npx shadcn@latest init --base base`): the web keeps the real `@base-ui/react`, and the
islands bundle swaps it for native-backed shims, so the components in `components/ui/` stay unchanged. Overlays look
as mobile Safari and Chrome show them, drawn natively from your CSS with native animation: a Dialog or AlertDialog is
your centered card over its backdrop, a Sheet slides in from its `side` with your width, DropdownMenu, Select and
Popover are your popups anchored to the trigger (flipping at the screen's edges, submenus beside their item), a
ContextMenu opens at the finger of a long-press, a Drawer (a bottom sheet on the web too) is a native sheet with
detents from its content or snap points, and tooltips stay hidden on touch, as on the web. Backdrop taps, Escape and
Android's back dismiss them; a modal dialog locks the page's scroll and hides it from VoiceOver/TalkBack. The controls
(Switch, Checkbox, Radio, Slider, Toggle, Tabs, Accordion…) are drawn from your CSS. HoverCard opens on a long-press of
its trigger (hover means nothing on a phone), NavigationMenu opens an item's content under its trigger on a tap, and
Menubar, Command (cmdk) and InputOTP (`input-otp`) run natively too; Combobox, Calendar (react-day-picker: a layout
gap, for now), Resizable are web islands, each with its reason on the dev button. Toasts (`sonner`'s `toast()`, Base UI's toast manager) keep
your look (sonner's own style and your `toastOptions`; your Base UI `<ToastList>` markup) and get native stacking,
slide-in and swipe-to-dismiss above the app and its sheets.

A Drawer with `modal={false}` and `open` kept true (`snapPoints`, `snapPoint`, `onSnapPointChange`) is a **persistent
sheet**, like Stocks' news or Maps' card: never dimmed, the page behind scrolls and takes taps at every snap point, a
swipe below the lowest springs back and asks `onOpenChange`, it rests above the tab bar (iOS keeps the system tab bar
on top, the standalone one or, with `minimize="on-scroll-down"`, the tab bar controller's, which does not minimize under
it; Android's bar does not slide away under it) and stays with its page across a tab switch, a push or a back swipe
(back swipes ignore it: it is the page's). A page tap with a Dialog open inside a dismissible one closes only the
Dialog, as in Chrome. `native-glass` on its content gives the system's Liquid Glass sheet on iOS 26. It is a phone
layout: on an iPad at regular width (the tab bar controller's bar at the top) it is a form-sheet card over the screen,
so show it on phones (for example, hiding it from 600 px).

shadcn on Radix (`@radix-ui/react-*`, the `radix-ui` package) gets the same treatment: every Radix primitive shadcn's
components use has a native-backed shim with Radix's props, `data-state` / `data-side` attributes and callbacks, so
Radix-era classes (`data-[state=open]:`) style it as on the web. Menubar keeps one menu open at a time (a tap on another
trigger switches to it, a hardware keyboard's arrows move between menus); NavigationMenu renders its Viewport where
your wrapper puts it, sized from the open item (`--radix-navigation-menu-viewport-width/-height`), with Radix's
`data-motion` between items; a link's `onSelect` runs and the menu closes, a tap outside closes it.

shadcn's React Aria flavour (`npx shadcn init -b aria`: `react-aria-components`) and HeroUI v3 (built on it) are native
as well: the islands bundle swaps `react-aria-components` for a shim with React Aria's components, contexts and slots
(`slot="close"`, `slot="title"`), render props (`className={({ isSelected }) => …}`, `composeRenderProps`) and its
attributes (`data-selected="true"`, `data-entering` / `data-exiting` while your tw-animate-css animations run), on the
same native overlays, menus and sliders as above. DialogTrigger + Modal / ModalOverlay present your card over its dim,
Popover / MenuTrigger / Select / ComboBox popups anchor to their trigger (`placement`, `offset`), a ComboBox filters its
list as you type, Calendar / RangeCalendar, Tabs, Disclosure, Checkbox, Switch, RadioGroup, ToggleButton(Group), Slider,
TextField, SearchField + Autocomplete (Command) and Table render from your CSS; `MenuTrigger trigger="contextMenu"`
opens on a long press, HeroUI's Tooltip runs natively. Forms: `Form validationErrors`, `validate()` and `isRequired`
on TextField / SearchField use native constraint validation (the default `validationBehavior="native"`), server
errors and `isInvalid` show on Select, ComboBox, RadioGroup and CheckboxGroup; not yet: `isRequired` / `validate()` of
those four and of a lone Checkbox checked at submit, and a form reset clearing shown errors.
A file that also uses a part the shim does not have (drag and drop,
GridList, Tree, Color pickers, DateField / TimeField / DatePicker, NumberField, Toast), or calls React Aria's DOM hooks
itself (`useFocusRing`, `usePress`), stays a web island, with its reason on the dev button; the ones that touch no DOM
(`useFilter`, `mergeProps`, `useId`, `useLocale`, `useDateFormatter`, `useNumberFormatter`, `VisuallyHidden`…, also from
the bare `react-aria` barrel) are fine.

shadcn's Carousel (Embla) is native too: the islands bundle swaps `embla-carousel-react` (and `embla-carousel`,
`embla-carousel-auto-scroll`) for a shim with Embla's API, and the carousel's viewport becomes a native scroll view.
Drags, momentum and the rubber band are the platform's; slides come to rest where Embla puts them (`align`,
`slidesToScroll`, `containScroll`, `dragFree`, `skipSnaps`, `startIndex`, `duration`, a vertical `axis`, `watchDrag`,
`breakpoints`; `scrollTo`/`scrollNext`/`scrollPrev`, `selectedScrollSnap`, `slidesInView`, `scrollProgress` and the
`select`/`scroll`/`settle`/`reInit`/`pointerDown` events for your dots and counters). `loop: true` loops natively, as
native apps do it: the slide views move to the other end, your React slides are never duplicated (their state stays).
`embla-carousel-autoplay` and `-class-names` run unchanged; auto-scroll drifts the offset natively, a marquee when it
loops. A plugin that drives Embla's engine itself (fade, wheel gestures…) makes its module a web island, and the dev
panel says why. Not native yet: `direction: "rtl"` (the carousel stays at its first slide and a dev warning says so;
mark the component `"use web"`). A plain CSS marquee (a track of the items twice, `translateX(-50%)` forever) already
animates natively.

Surfaces are your CSS: `backdrop-blur-*` is drawn as the browser draws it (iOS: a `fixed` or `sticky` box, or one
over video, a web island or Metal, keeps UIKit's blur material, which saturates colours up to ×1.8 and stops at a 30 px
radius), never as Liquid Glass. Ask for glass with
`native-glass` / `native-glass-clear` (tinted by the element's background; it appears and disappears by animating the
glass, not its alpha) or for the system blur material with `native-blur`. Liquid Glass needs iOS 26: on older iOS and
on Android the element draws its own CSS, so pair it with the look you want there (`bg-black/60 backdrop-blur-md
native-glass`). Where the glass needs a look of its own (a light lens with dark text over a dark pill elsewhere), style it
with the `glass:` variant, which applies only where Liquid Glass is drawn (not under Reduce Transparency): `bg-zinc-900 text-white native-glass
glass:bg-white/40 glass:text-zinc-900` (Platform differences). `alert()`, `confirm()` and `prompt()` show
native alerts and block until answered, as in the browser.

Glass children of one parent render as one group (UIKit's UIGlassContainerEffect) when every element child is glass:
shapes closer than the parent's `--native-glass-spacing` (px, default 0) merge, and they split as they move apart, as
system glass does; a child's `z-index` orders it inside the group only (on iOS it stays under content after the group
that it overlaps; a menu or tooltip inside a glass child paints over it as on the web). A search button that stretches into a search field
(iOS 26's Music, Photos, App Store) is a pill whose width transitions and a close button tucked under it: while they
overlap they are one shape, and the close button pulls out of the pill's end as it grows (the showcase's "Glass search",
`go/showcase/components/search/glass-search.tsx`). On Android and older iOS the
same markup is the frosted pill its CSS draws (`bg-white/70 backdrop-blur-xl`), the hidden close button faded out:

```tsx
<div className="flex justify-end [--native-glass-spacing:10px]">
  <div className={`relative z-10 flex h-11 items-center overflow-hidden rounded-full bg-white/70 backdrop-blur-xl
      native-glass glass:bg-transparent transition-[width] duration-500 ${open ? "w-[calc(100%-56px)]" : "w-11"}`}>
    <button aria-label="Search" className="grid size-11 shrink-0 place-items-center"
      onClick={() => { setOpen(true); input.current?.focus({ preventScroll: true }); }}>
      <SearchIcon />
    </button>
    <input ref={input} type="search" className="min-w-0 flex-1 bg-transparent outline-none"
      onKeyDown={(e) => e.key === "Escape" && close()} />
  </div>
  <button aria-label="Close search" onClick={close} className={`grid size-11 shrink-0 place-items-center rounded-full
      bg-white/70 backdrop-blur-xl native-glass glass:bg-transparent transition-[margin-left,opacity] duration-500
      ${open ? "ml-3" : "pointer-events-none -ml-11 not-glass:opacity-0"}`}>
    <CloseIcon />
  </button>
</div>
```

Styled menus and selects keep your design. For the phone’s menu, use a plain `<select>` (Native Select).
System presentation is available for dialogs (including sheets), drawers, popovers and tooltips. On iPhones, dialogs
and popovers open as sheets. On iPads they open as centered modals and anchored popovers. A long press shows a tooltip
on touchscreens. Set defaults in `next-native.config.json` with the keys `dialog`, `drawer`, `popover` and `tooltip`.

```json
{ "presentation": { "dialog": "system", "tooltip": "system" } }
```

Use `{ "presentation": "system" }` for these four kinds. Or set `data-native-overlay` on the popup, for example `<Dialog.Popup data-native-overlay="sheet">`.
A specific choice overrides the config. `none` suppresses the overlay, releases focus and requests closure.
The values are `auto`, `system`,
`sheet`, `popover`, `modal`, `callout`, `inline` and `none`. The agent tree shows each overlay's decision
(`presentation: inline (auto: popover, the app's markup)`).

## shadcn/ui on UI SDK

[UI SDK](https://ui-sdk.dev) (`@ui-sdk/react` on `@ui-sdk/core`) gets the same treatment as Base UI and Radix: the web
keeps the real UI SDK, and the islands bundle swaps each `@ui-sdk/react/<component>` import for a native-backed shim
with UI SDK's parts, props and callbacks, so components built on it (shadcn's, or your own) stay unchanged. Every part
carries UI SDK's `data-slot` and state attributes (`data-open`, `data-checked`, `data-side`, `data-starting-style`…),
so `@ui-sdk/core/web.css` or your own CSS styles it as on the web, and `className` / `style` / `render` / children can
be functions of the part's state. Callbacks get the new value first, then `details` (`reason`, `cancel()`; a Close
part's `value` is `details.returnValue`); an `onClick` that calls `preventDefault()` skips the part's own action; a
menu's `onAction(value)`, an item's `onSelect`, a Close's or Button's `action` that returns a Promise stays pending
(`data-pending`) until it settles; controllers (`createDialogController()`, `createSwitchController()` & co., from `@ui-sdk/react/<component>` or
`@ui-sdk/core/<component>`) open and close popups and drive controls from anywhere; a trigger outside its root finds it
through `controller`.
Parts may be rendered from server components: they share their root's state natively (in a web island each part
would be a separate island).

Popups present as on mobile web, drawn natively from your CSS: Dialog and AlertDialog your card over its backdrop,
Popover, Menu, Select, HoverCard and NavigationMenu anchored to their trigger (flipping at the screen's edges,
submenus beside their item, NavigationMenu's viewport sized from the open item), Drawer a native sheet with your
`snapPoints` as detents, toasts (`toast()`, `createToaster()`, your `ToastRegion` markup) stacked above the app with
native swipe-to-dismiss, and `confirm()` as an alert dialog under `OverlayHost`. A `<form method="dialog">` inside a
popup closes it with the submitter's value. `presentation="sheet"` (or `"auto"`
on a phone, as UI SDK decides) uses a native sheet for the app’s content. Styled menus and selects keep their parts. An outside tap and Android's Back close a dismissible popup (an AlertDialog
only on Back), as Chrome on Android does. Tooltips stay closed on a tap, as UI SDK's do on a touch screen, unless
they are `toggleable`. The controls (Button, Toggle, ToggleGroup, Toolbar, Switch, Checkbox, Radio, Slider,
SegmentedControl, Tabs, Accordion, Collapsible, Field, Input, Textarea, Progress, Meter, ScrollArea, Avatar) are
native elements with UI SDK's roles, ARIA state, keyboard handling for a hardware keyboard and form fields (a `required`
one without a value blocks its form's submit and shows its `FieldError`). Entries
without a shim (Combobox, Autocomplete, Command, Calendar, DatePicker, ColorPicker, Listbox, Tree, Carousel…) and a
module that uses a part a shim lacks (SelectInput's search, async options) keep the real UI SDK: native where it needs
no DOM the runtime lacks (its run-time `<style>` and MutationObserver are native), else a web island, with the reason
on the dev button. Not yet: `createConfirm`, `createOverlays`, `createInputController`, `onDismissAttempt`, trigger `shortcut`s, hover delays; a Drawer `side` other than bottom (a dev warning); on iOS a
Drawer with its own grip shows two grabbers (yours and the system's); screen readers not checked.

Run-time `<style>` elements (created, filled by `textContent`, a text node or `sheet.insertRule()`, put in `<head>` or
`<body>`) join the build's cascade natively, as UI SDK writes them, and `MutationObserver` is native,
through the global `document` (also `window.` / `globalThis.document`) or a
document a library is handed (`doc.createElement("style")`, UI SDK's). A run-time sheet's custom property
(`:root { --brand: … }`) overrides the build's as in Chrome (a sheet prepended before the app's CSS loses to it), and a
dev islands reload applies the new sheets. Not yet: a var the build declares
only in a dark theme block (a prepended `:root` still wins there), a prepended class rule on `<html>` (`.dark { --x }`)
ranked below the build's `:root` (LIMITS). Run-time sheets also leave out conditional `@keyframes`, `@font-face`, `@container` and
nested rules.

## Storage: IndexedDB, localStorage, sessionStorage

Client components keep data on the device with the web's own APIs, so libraries work unchanged: Dexie (live queries
included), idb-keyval, `idb`, TanStack Query / Zustand persisters, SDK caches. `indexedDB` is a full IndexedDB 3.0
(stores, indexes, cursors, key ranges, versionchange, transactions with the web's lifetime) over the system SQLite,
one database file per app that survives kills, relaunches and updates; a transaction's writes are on disk when its
`complete` event fires. Nothing loads or opens until a page touches `indexedDB`.

```tsx
"use client";
import Dexie from "dexie";
import { useLiveQuery } from "dexie-react-hooks";
const db = new Dexie("todos");
db.version(1).stores({ todos: "++id, done" });
// const todos = useLiveQuery(() => db.todos.toArray());
```

`localStorage` persists per app (written within 100 ms of a change and when the app goes to the background);
`sessionStorage` lasts as long as the app process (a cold launch starts a new "tab"); both have the web's 5 MB quota.
Differences: `navigator.storage.estimate()` reports usage against a nominal 1 GiB, and a web island (`"use web"`, a
WebView) has its own IndexedDB and sessionStorage; its localStorage writes and native's cross both ways, with `storage`
events (as between a browser's tabs), and so do the app's `Event` / `CustomEvent`s dispatched on `window`.

## Secrets: `@next-native/core/secure-store`

A session cookie set by your server (`HttpOnly`) needs nothing: the app's cookie jar keeps it out of JavaScript, is
encrypted by the OS at rest and stays on the device (no backups, no device-to-device transfer). For a secret your client
code holds (a refresh token, an API key), the web has no API, so next-native has a small module: iOS Keychain
(after first unlock, this device only), Android Keystore AES-GCM; in a browser a plain `localStorage` fallback whose
`isSecure()` says false. The same calls work in `"use web"` islands (they reach the native store).

```tsx
"use client";
import { getItem, removeItem, setItem } from "@next-native/core/secure-store";
await setItem("refresh-token", token);
const token = await getItem("refresh-token"); // string | null
```

Values are deleted with the app on both platforms. Guide: `docs/guides/secure-store.md`.

## Store review and the app's settings: `@next-native/core/app-store`

The web has no API to ask for a rating or to open the system settings, so a small module does (expo-store-review,
expo-linking's `openSettings`), the same from client components and `"use web"` islands:

```tsx
"use client";
import { openSettings, requestReview, storeUrl } from "@next-native/core/app-store";
await requestReview();        // true: the store took the request (it never says whether it showed)
const url = await storeUrl(); // the app's store page, or null
await openSettings();         // the app's page in Settings
```

`requestReview()`: iOS StoreKit's review prompt, StoreKit loaded on the first call (always shown in a debug build, never in TestFlight, at most three
times a year in an App Store build); Android Play In-App Review, linked only into a release build whose code calls
`requestReview` (Play shows it only to an app installed from Play; debug builds resolve false); a browser resolves
false. `storeUrl()`: iOS `https://apps.apple.com/app/id<id>` from next-native.config.json `updates.ios.appStoreId` (null
without it), Android the Play page of the applicationId, a browser null. `openSettings()` rejects with code
`E_UNAVAILABLE` in a browser.

## Files: the Origin Private File System (`navigator.storage.getDirectory()`)

Files the app keeps for itself use the web's Origin Private File System, unchanged: `navigator.storage.getDirectory()`
gives the root `FileSystemDirectoryHandle` (`getFileHandle` / `getDirectoryHandle` with `create`, `removeEntry` with
`recursive`, `entries` / `keys` / `values` / `for await`, `resolve`, `isSameEntry`, `remove`), a
`FileSystemFileHandle` reads with `getFile()` (a `File` snapshot: `lastModified`, the type from the extension) and
writes with `createWritable()` (a `WritableStream`: `write` of strings, buffers, Blobs or `{type: "write" | "seek" |
"truncate"}`, `seek`, `truncate`, `close`, `abort`, `keepExistingData`, `mode: "exclusive"`, `pipeTo` from a
fetch body), `move()` renames or moves a file. As in Chrome a write lands atomically on `close()` (until then readers
see the old contents), and a file with an open writable cannot be removed or moved (NoModificationAllowedError).
Handles can be stored in IndexedDB. Files live in the app's storage next to IndexedDB's (iOS Application
Support, Android `filesDir`) and survive kills, relaunches and updates; `navigator.storage.estimate()` counts them.

```tsx
"use client";
const root = await navigator.storage.getDirectory();
const file = await (await root.getDirectoryHandle("notes", { create: true })).getFileHandle("a.txt", { create: true });
const w = await file.createWritable();
await w.write("hello");
await w.close();
const text = await (await file.getFile()).text();
```

Differences: no `createSyncAccessHandle()` (dedicated workers only, and the runtime has none: sqlite-wasm's OPFS VFS
needs it) and no `getUniqueId()` (Chrome has none either); handles cross `postMessage` and `MessageChannel` ports, as in Chrome. A web island
(`"use web"`) has its WebView's own OPFS, not shared with native components.

## Motion: `devicemotion`, `deviceorientation`

Tilt, shake and compass-free orientation effects use the web's events, unchanged (react-use's `useMotion` /
`useOrientation`, tilt cards, shake detection): listen on `window` (or set `window.ondevicemotion` /
`ondeviceorientation` / `ondeviceorientationabsolute`) and the sensors run while a listener is there, never in the
background. As Chrome reports them: `devicemotion` every 16 ms with `acceleration` and `accelerationIncludingGravity`
(m/s²), `rotationRate` (deg/s) and `interval`; `deviceorientation` (`alpha` / `beta` / `gamma` in degrees,
`absolute: false`) when an angle moved by 0.1°; Android also fires `deviceorientationabsolute` (against magnetic
north). Values are rounded as Chrome rounds them and stay in the device's own frame whatever the screen's rotation.

iOS asks first, as Safari does: call `DeviceMotionEvent.requestPermission()` (and/or
`DeviceOrientationEvent.requestPermission()`) from a tap; it answers `"granted"` or `"denied"` and no event fires
before `"granted"`. Core Motion shows no system prompt; the app declares the use, else the answer is `"denied"`:

```json
{ "permissions": { "motion": "Tilt the card to see it move." } }
```

(next-native.config.json → `NSMotionUsageDescription`; `next-native check` flags motion code without it.) On Android
`requestPermission()` answers `"granted"` at once, as Chrome does, and events need no permission. The sensors run only while a
page listens.

See [the native API migration](guides/native-api-migration.md) for all behavior options and the one-minor fallback.
Use [control options](guides/native-look.md) for plain `<select>` and date pickers. CSS paints switches and sliders.

## Haptics

As native apps: no haptic on plain taps, and native controls play theirs (a Switch toggling, a long-press context
menu, a sheet settling on a detent). Use `<button data-native-haptic="light">Save</button>`.
The attribute inherits. Activation plays it unless disabled. Other choices are `medium`, `heavy`, `soft`,
`rigid`, `selection`, `success`, `warning`, `error`, `none` (mute) and `auto` (platform default). From code,
`navigator.vibrate(pattern)` works (impacts by length), or `@next-native/core/haptics`:

```ts
import { impact, selection, success, warning, error } from "@next-native/core/haptics";
impact("medium"); success(); // web build: navigator.vibrate where the browser has it, else nothing
```

Everything goes through UIKit's feedback generators and Android's `performHapticFeedback`, so the user's System Haptics
/ Touch feedback setting applies.

## Titled alerts

`alert()` / `confirm()` show the system alert with the platform's OK / Cancel. For React Native's `Alert.alert(title,
message, buttons)`, a title and your own buttons, use `@next-native/core/alert`:

```ts
import { alert } from "@next-native/core/alert";
const i = await alert({
  title: "Add Lombok to your trip?",
  message: "It is not a stop yet.",
  buttons: [{ label: "Not now", style: "cancel" }, { label: "Add stop", onPress: addStop }],
}); // 1: "Add stop"
```

iOS: a UIAlertController (`destructive` red, the `cancel` button where UIKit puts it; only the first `cancel` button is
the cancel action); Android: an AlertDialog with React Native's button slots (more than three stack; `destructive` in
Material's error colour), back answers the cancel button and does nothing without one. Without `buttons`: one OK, the
platform's localized one. It resolves to the pressed button's index (the cancel button's for back / Escape, -1 if it
closed without one). The web build shows a modal `<dialog>`, so the same code runs in a browser; without a cancel button
it refuses Escape only as far as the browser lets a page (Chrome: once per tap), then resolves -1.

## Shrinking photos before an upload

A canvas (`drawImage` + `toBlob`) makes a component a web island natively. `@next-native/core/image` resizes without one, and
the same call works on the web:

```tsx
import { resizeImage } from "@next-native/core/image";
const small = await resizeImage(file, { maxSide: 1600, type: "image/jpeg", quality: 0.85 }); // Blob
const wide = await resizeImage(file, { maxWidth: 1280 }); // Expo's manipulateAsync resize: { width: 1280 }
```

`maxSide` bounds the longest side (default 1600 when neither `maxWidth` nor `maxHeight` is given), `maxWidth` /
`maxHeight` one side each (a portrait photo: `maxWidth: 1280` gives 1280 × 1707, `maxSide: 1280` 960 × 1280); with
several the tightest wins. EXIF orientation applied, no metadata kept (no EXIF / GPS; iOS and Android keep a non-sRGB
colour profile, the web converts to sRGB), never upscaled, bounds floored to whole pixels; `image/webp` is a JPEG on iOS (read
`small.type`). iOS: ImageIO; Android: ImageDecoder + `Bitmap.compress`; web: `createImageBitmap` + a canvas.

## Pull-to-refresh

The web has no pull-to-refresh API, so lists ported from React Native (`RefreshControl`) ask for it. On a server page,
a pull refreshes the route (`router.refresh()`):

```tsx
import { PullToRefresh } from "@next-native/core/refresh";

<PullToRefresh className="flex flex-col">{rows}</PullToRefresh>
```

In a client component, `onRefresh` runs instead and the spinner stays until its promise settles:

```tsx
<PullToRefresh onRefresh={() => queryClient.invalidateQueries({ queryKey: ["friends"] })}>{rows}</PullToRefresh>
```

A list that scrolls in its own box under a fixed header (React Native's `ScrollView` + `RefreshControl` below a
header) gets the control on that box: the spinner comes out under the box's top edge, the header stays put. Put the
`PullToRefresh` on the box, around it (its only child), or inside it:

```tsx
<div className="flex h-dvh flex-col">
  <Header />
  <PullToRefresh className="flex-1 overflow-y-auto" tint="black" onRefresh={refetch}>{rows}</PullToRefresh>
</div>
```

The box is the nearest `overflow-y: auto | scroll` element of the `PullToRefresh` itself, the element it wraps alone,
or its ancestors; with none, the page. A pull at a box's top is that box's (an inner box with its own control first);
the page keeps its own. `tint` colours the spinner (any CSS colour; `light-dark(black, white)` follows the element's
`color-scheme`; or `[--native-refresh-tint:…]` in a class); `tint="transparent"` hides the system spinner (on Android
its disc too) so the app can show its own loading row, as Expo apps do with `tintColor="transparent"`.

One owner per page, and per box (the first element styled with it, which for nested ones is the outer: a
`<PullToRefresh>` in a layout takes the page's pull and an inner page-wide `onRefresh` never runs): UIKit's
`UIRefreshControl` on iOS, a Material-style indicator on Android (framework views, no AndroidX). A `PullToRefresh` that
unmounts while its `onRefresh` runs (a skeleton in place of the list) takes the spinner with it, as React Native's
`RefreshControl` does. **The web**: unchanged, the build renders the same `div` with its children (no control: browsers
have no pull-to-refresh API) and never calls `onRefresh`; `tint` is an inert custom property there.
`overscroll-behavior-y: none` on the root (on a box: the box's) turns it off (`contain` does not).

## Location (`navigator.geolocation`)

Use `getCurrentPosition`, `watchPosition` and `clearWatch` on `navigator.geolocation`.
The first request can prompt for access. Declare the location purpose and rebuild.
See [permission changes and Android location providers](../packages/next-native/skill/next-native/references/web-apis.md#returning-from-settings).

```jsonc
// next-native.config.json
{ "permissions": { "location": "Show the stores near you." } }
```

Builds then get `NSLocationWhenInUseUsageDescription` and Android's `ACCESS_COARSE_LOCATION` / `ACCESS_FINE_LOCATION`
(the user may pick approximate). An app without it declares nothing and every request fails with `PERMISSION_DENIED`;
`next-native check` points at such code. When in use only: no background location. A denial is remembered (the user
can grant it in the system settings; `permissions.query` follows). Test on a simulator with `xcrun simctl location
<udid> set <lat>,<lon>`; on an emulator with `adb emu geo fix <lon> <lat>`. In a web island, Android's WebView follows the app's permission; iOS's WKWebView adds WebKit's
own per-page prompt.

## Sharing (`navigator.share`)

Web Share with files, as Chrome on Android runs it: the system's share sheet with the page's files, title, text and
url. Same code as in Chrome and Safari:

```tsx
"use client";
async function sharePhoto(file: File, pdfBytes: Uint8Array) {
  const report = new File([pdfBytes], "report.pdf", { type: "application/pdf" }); // a Blob must become a File
  const data = { files: [file, report], title: "Trip", text: "Photos and the plan" };
  if (!navigator.canShare?.(data)) return; // desktop browsers without file sharing, Android web islands
  try { await navigator.share(data); } catch (e) { if ((e as Error).name !== "AbortError") throw e; } // dismissed: AbortError
}
// <input type="file" onChange={(e) => setFile(e.currentTarget.files![0])} /> <button onClick={() => sharePhoto(file, bytes)}>Share</button>
```

iOS shows `UIActivityViewController` over the files, each named by `File.name` (Save Image for a picture, Save to
Files, Mail and Messages attachments, AirDrop; every app's Info.plist has the add-only photo text Save Image asks
for). Android sends `ACTION_SEND` (one file) or `ACTION_SEND_MULTIPLE` through the app's own provider, typed as Chrome
does (`image/png`, `image/*` for mixed pictures, `*/*`), the text as `EXTRA_TEXT`, the title as the subject.

Chrome's rules apply on both: call it from a tap or a key press (a form's `onSubmit`, a checkbox's or picker's
`onChange` and typing count too; a script's `el.click()` / `form.requestSubmit()` from a timer does not:
`NotAllowedError`; the tap is used up, so a second share in the same tap fails too), one share at a time (`InvalidStateError`), at most 10 files and 50 MiB, and only Chrome's
file types: a name with a known extension (pdf, images, audio, video, text, csv, html…) and a `type` from its list
(`new File([b], "a.png")` without `{ type: "image/png" }` is refused, `NotAllowedError: Permission denied`, as in
Chrome). `canShare` checks the data's shape only (true for any non-empty `files`), as Chrome's. A `MediaRecorder` clip
(`audio/mp4`) goes as `new File([clip], "memo.m4a", { type: "audio/x-m4a" })`. In a web island (`"use web"`) the
WebView's own `navigator.share` runs (WKWebView's on iOS; Android's WebView has no `navigator.share`).

## Contacts (`navigator.contacts`)

The Contact Picker API, as Chrome on Android has it: the user picks contacts in the system's picker and the app gets
only what was picked, no permission and no prompt.

```tsx
"use client";
async function findFriends() {
  if (!("contacts" in navigator)) return; // desktop browsers, Safari, web islands
  // `email` or `tel`, not both: Android returns `email: []` and `tel: []` when both are asked for (below)
  const picked = await navigator.contacts.select(["name", "tel"], { multiple: true });
  // [{ name: ["Kate Bell"], tel: ["(555) 564-8583", "(415) 555-3695"] }] (iOS, Chrome; Android: the number tapped);
  // [] when the user cancels
}
// <button onClick={findFriends}>Find friends</button>
```

Call it from a tap (a `SecurityError` otherwise, as Chrome), one picker at a time (`InvalidStateError`); properties
`name`, `email`, `tel` (`getProperties()`). iOS shows `CNContactPickerViewController` (with `multiple`, its selection
list and Done). Android shows the system picker and picks one contact even with `multiple`; asked for `email` or
`tel` without the other (`["tel"]`, `["name", "tel"]`) it shows the e-mail / phone list and returns the entry the user
tapped with its contact's name. **Android: `email` and `tel` together** (`["name", "email", "tel"]`, Chrome's own
example, or `["email", "tel"]`) **come back `[]`**, the name only (the picker's grant does not reach the contact's
e-mails and phones without `READ_CONTACTS`; no error, a logcat line): ask for one of them, or call `select` twice. In a
browser it is Chrome on Android only (desktop Chrome, Safari and Firefox have no `navigator.contacts`: keep the
feature test); in a `"use web"` island it is undefined (WebViews have none).

## Screen Wake Lock (`navigator.wakeLock`)

Keep the screen on while a page needs it (a recipe, a timer, a boarding pass), as on the web: iOS turns its idle timer
off, Android sets `FLAG_KEEP_SCREEN_ON` on the app's window, while at least one sentinel is held.

```tsx
"use client";
import { useEffect } from "react";

export function KeepAwake() {
  useEffect(() => {
    let sentinel: WakeLockSentinel | null = null;
    const take = () => navigator.wakeLock?.request("screen").then((s) => { sentinel = s; }, () => {});
    // the lock goes when the app is in the background (as a hidden tab's): take it again when it comes back
    const onVisible = () => { if (document.visibilityState === "visible") take(); };
    take();
    document.addEventListener("visibilitychange", onVisible);
    return () => { document.removeEventListener("visibilitychange", onVisible); sentinel?.release(); };
  }, []);
  return null;
}
```

As in Chrome: `request()` takes `"screen"` only (another type is a `TypeError`), resolves a `WakeLockSentinel`
(`type`, `released`, `release()`, `onrelease` / the `release` event); no permission, no prompt. When the app goes to
the background (or the system sign-in sheet covers it) every sentinel is released, its `release` event before
`visibilitychange`; nothing is taken back on return. A request while the page is hidden rejects with `NotAllowedError`.
Several sentinels share one lock: the screen may sleep again once the last is released. The page's own navigations
keep it (one document, as Next's client navigations in a browser). A release build leaves the module out when no code
names `wakeLock`. Expo's `expo-keep-awake` maps to it (skill: porting-from-expo).

## Barcodes (`BarcodeDetector`)

The Shape Detection API's `BarcodeDetector`, as Chrome has it, on still pictures: a photo the user takes, a picture on
the page.

```tsx
"use client";
async function onPhoto(e: React.ChangeEvent<HTMLInputElement>) {
  const file = e.target.files?.[0];
  if (!file || !("BarcodeDetector" in globalThis)) return; // Safari, Firefox, Chrome on Windows / Linux
  const codes = await new BarcodeDetector({ formats: ["qr_code", "ean_13"] }).detect(file);
  // [{ rawValue: "https://…", format: "qr_code", boundingBox: DOMRectReadOnly, cornerPoints: [{ x, y } ×4] }]; [] none
}
// <input type="file" accept="image/*" capture="environment" onChange={onPhoto} />
```

`detect` takes a `Blob` / `File` (a photo from `<input capture>` or `Camera.takePhoto()`; Chrome itself rejects a
Blob: pass an `<img>` or `createImageBitmap(file)` there), an `<img>` or an `ImageBitmap` (`createImageBitmap(file,
sx, sy, sw, sh)` searches only that part). Boxes and corners are in the picture's pixels as shown (a phone photo's
EXIF orientation applied). Formats (`BarcodeDetector.getSupportedFormats()`): iOS `aztec`, `code_128`, `code_39`,
`code_93`, `data_matrix`, `ean_13`, `ean_8`, `itf`, `pdf417`, `qr_code`, `upc_e` (Vision, as Chrome on macOS; a UPC-A
reads as `ean_13` with a leading 0); Android those and `codabar`, `upc_a` (ZXing, as Chrome on Android's list).
Android adds ZXing (+160 KiB) only to a release whose code names `BarcodeDetector`. No live scanner (no camera
stream natively): a scanner view is a native module of your own (VisionKit `DataScannerViewController`).

## Passkeys (`navigator.credentials`, WebAuthn)

Passkey code written for the web runs unchanged: `navigator.credentials.create({ publicKey })` / `.get({ publicKey })`
and `@simplewebauthn/browser` (Better Auth's passkey plugin, Auth.js's WebAuthn provider) open the platform's passkey
sheet (iOS 17+: ASAuthorization; Android 14+: Credential Manager, Google Password Manager and other providers). The
passkeys are your website's: same rp id, same accounts.

```jsonc
// next-native.config.json: the rp id(s) your passkeys use
"passkeys": { "domains": ["example.com"] }
```

The domain serves `/.well-known/apple-app-site-association` (`webcredentials`, `<team id>.<bundle id>`) and
`/.well-known/assetlinks.json` (`get_login_creds`, the signing certificate's SHA-256), and the server accepts the app's
origins in `clientDataJSON`: iOS `https://<rp id>`, Android `android:apk-key-hash:<…>` (`expectedOrigin` list). No
passkey autofill (conditional mediation: `isConditionalMediationAvailable()` is false), no `localhost` rp id natively,
`PublicKeyCredential` undefined below Android 14, and none in a `"use web"` island (iOS: `SecurityError`, the
island's page is `nn-web://app`; Android's WebView has none; `doctor` warns): call it from a native client
component. Guide: `docs/guides/passkeys.md`.

## Microphone (`getUserMedia` + `MediaRecorder`)

Plain web code records a voice clip in a client component, native or a web island:
`navigator.mediaDevices.getUserMedia({ audio: true })`, `new MediaRecorder(stream)`, `start()` / `stop()`, the clip in
`dataavailable` (a Blob: upload it with `FormData`, play it with `URL.createObjectURL` + `<audio>`;
`fetch(URL.createObjectURL(blob))` and `XMLHttpRequest` read a `blob:` URL as Chrome: GET only, one `Range`, a revoked
URL fails with `TypeError`). Declare the
microphone with the text iOS shows in its prompt:

```jsonc
// next-native.config.json
{ "permissions": { "microphone": "Record a voice message." } }
```

Builds then get `NSMicrophoneUsageDescription` and Android's `RECORD_AUDIO`; without it `getUserMedia` rejects with
`NotAllowedError` and `next-native check` points at the code. Natively the platform's recorder writes AAC in MP4
(`audio/mp4;codecs=mp4a.40.2`; `isTypeSupported` is false for WebM, so pick the type with it), events and errors as
Chrome's; the clip comes in one `dataavailable` at `stop()` (no chunks while recording), one recording at a time. A
level meter works natively: `new AudioContext()`, `createMediaStreamSource(stream).connect(analyser)` and the
`AnalyserNode`'s `get…Data` over the platform's microphone capture (raw input: no auto-gain), with Chrome's values; the
rest of Web Audio (gain, oscillators, `ScriptProcessor`, worklets, playback) is not there, and `AudioContext` exists only
in apps whose code names `createMediaStreamSource` / `MediaStreamAudioSourceNode` (or `"islands": { "webApis":
["WebAudio"] }`), so howler / use-sound keep falling back to `<audio>` (`check` flags a WebM type, `start(timeslice)` and Web Audio beyond a
meter). A `"use web"` island records with the WebView's own recorder (WebM on Android, live chunks, all of Web Audio).
No camera stream (`video`: `NotAllowedError`). Details: `docs/LIMITS.md`.

## Camera (`Camera.takePhoto`, `<input type="file" capture>`)

Both open the system camera. iOS shows the text of `permissions.camera` in its prompt (without it: "Take a photo to show in
the app."):

```jsonc
// next-native.config.json
{ "permissions": { "camera": "Take a photo of your receipt." } }
```

An iOS release build whose code opens no camera (no Camera module call, no file input, no iframe, no camera code in
`native/ios` or a package) has no `UIImagePickerController` and no camera or photo library usage text, so App Review finds
nothing to ask about; the build prints `camera: left out`. Set `permissions.camera` to keep it in when the code does not show
it: a file input that arrives at run time as HTML (a CMS, `dangerouslySetInnerHTML`) or with a later deployment.

## Realtime: `WebSocket`, `EventSource`, `MessageChannel`

Client components use the web's realtime APIs unchanged (a chat's own socket, Supabase Realtime, Liveblocks,
PartyKit, Pusher, Server-Sent Events from a Route Handler):

```tsx
useEffect(() => {
  const ws = new WebSocket("wss://chat.example.com/room/1", ["chat"]); // cookies and Origin as Chrome sends them
  ws.onmessage = (e) => setMessages((m) => [...m, e.data]);
  const events = new EventSource("/api/updates");                     // reconnects with Last-Event-ID
  events.addEventListener("price", (e) => setPrice(JSON.parse(e.data)));
  return () => { ws.close(1000, "bye"); events.close(); };
}, []);
```

`WebSocket` is a native socket per object (iOS URLSessionWebSocketTask, Android a small RFC 6455 client on the
framework's sockets) with the browser's states, close codes, `binaryType` and event order; `EventSource` and
`MessageChannel` are the specs in JS over the native `fetch`. The handshake and the event stream carry the app's
cookies, `ws://localhost` works in dev as `http://localhost` does. Sockets belong to the app's JS runtime: they stay
open across navigations and close with it (a dev reload, a relaunch); a connection the OS drops in the background
closes with code 1006, so reconnect on `close` as on the web.

Web Workers need a WebView. The compiler can select one automatically, but a component that returns `null` can stay native and fail when its effect calls `new Worker()`.
Put `"use web"` after `"use client"` in the file that runs the worker.

A file a web island's
module finds by `new URL("./x-worker.js", import.meta.url)`, a package path (pdf.js's
`new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url)`, maplibre-gl's `setWorkerUrl` recipe) or a template
(`` `./${name}.wasm` ``; no dotfiles) ships with the web islands as it is (also a literal against a variable holding
`import.meta.url`; a template against one does not ship: `check` names it), as Turbopack puts such a file in `static/media`: a `Worker` from
that URL starts in WKWebView and Android's WebView, release and dev, when its script is one plain `.js` / `.mjs` file.
Turbopack bundles a Worker's script, the web islands do not: a TypeScript script or one that imports other files does
not load there (`check` lists it; `docs/LIMITS.md`).

## The document head (`document.title`, metadata, head queries)

Native renders `<body>`; the head is kept beside it as inert elements (never a view, no layout, no style matching),
as Chrome's document has them: the route's metadata (`metadata` / `generateMetadata`, the viewport export), the root
layout's own `<head>`, and the `<title>` / `<meta>` / `<link>` React hoists from components. A navigation brings the
next route's metadata; the layouts a navigation keeps keep their elements. Client code reads them as on the web
(iOS: a navigation to a page that was not prefetched, always in dev, shows the new route before its content: a layout's
`usePathname()` is already the new path while `document.title` is `""` for a few hundred ms; prefetched navigations
have the title at once, as Chrome):

```tsx
document.title;                                                   // "Settings · Acme" (the first <title>)
document.title = "3 unread";                                      // sets it (nothing native shows the title)
document.querySelector('meta[name="csrf-token"]')?.getAttribute("content");
document.head.querySelector('link[rel="canonical"]')?.href;
document.querySelectorAll('link[rel="alternate"][hreflang]');
```

These are read-only element objects (attributes, `textContent`, `matches` / `closest`); adding to the head
(`document.head.appendChild(script)`) needs a DOM, so such a component is a web island. Where Chrome keeps an element
in `<body>` it is there too: Next 16 streams a dynamic page's metadata after the shell into `<body>` (a fully
prerendered page has it in the head), and an inline `<script>` / `<style>` stays where it was rendered. Server-rendered inline `<style>` elements are retained without applying their rules.
Client code can insert style text and CSSOM rules. React insertion effects publish the rules before
the corresponding class changes. This covers the tested Emotion and styled-components cards.
See [CSS-in-JS](../packages/next-native/skill/next-native/references/styling.md#css-in-js)
for supported insertion paths and DOM fallback.

`next/script` scripts run natively, as Next's runtime runs them in Chrome: `beforeInteractive` ones once, in order, before
the first client component renders (a `src` that fails to load or an `integrity` mismatch stops every later one),
`afterInteractive` ones (the default) when they mount, `lazyOnload` ones once the screen's scripts loaded, with `onLoad`
/ `onReady` / `onError` and Next's de-duplication by `id` / `src` (a page reached later mounts its own; one already
loaded calls `onReady` again). A `type` the browser does not run (`text/plain`, `application/ld+json`) is not run;
`type="module"` and `strategy="worker"` do not run natively. A server component's own inline `<script>` (the theme script of Next's preventing-flash guide; what it puts on `<html>` is in
the next launch's first frame already) runs once, before
the first client component and before `beforeInteractive` ones (head, then body, as Chrome's parser; a page without client
components starts JavaScript for them and for `beforeInteractive` ones, JSON-LD and `src` scripts do not); one that writes a
page element's text has no effect natively (`next-native check` says so), and a plain `<script src>` is not loaded. They run in the client components' JavaScript context,
where `document` is the same lite document client code gets (`document.currentScript`, the cookie, the title, head
queries, `documentElement`'s classes): an analytics script such as plausible or onedollarstats sends its page views
(a native push reaches its `history.pushState` wrapper), while a script that builds DOM (Google Tag Manager, a video
player's API) throws, logged by name, and its `onLoad` still fires as in Chrome. A `<link rel="stylesheet">` to another
origin (a font service's CSS) is fetched as a remote `@import` is (Fonts, below). The test hooks' DOM dump (`{"dom": true}`) shows the head as `<html>`'s first child.

**Fonts.** `next/font` (google and local) and the app's own `@font-face` files are bundled. A font service's stylesheet
works too, imported (`@import url("https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700&display=swap")`
at the top of globals.css) or linked (`<link rel="stylesheet" href="https://fonts.bunny.net/css?…">`): the build fetches
it with Chrome's user agent (so the same WOFF2 files and `unicode-range` subsets Chrome gets), converts its
`@font-face` rules and embeds every file they name (every subset: text of another script finds its face, as next/font
does it), and prints what that cost: `remote CSS (fonts.googleapis.com): Poppins: 12 font files, 206 KB embedded` (iOS,
WOFF2; Android stores them as TTF, larger). `next-native dev` fetches the sheet when the session starts and serves the
files to the device. Sheets and files are cached by URL in `node_modules/.cache/next-native/remote` (builds then work
offline). Embedded fonts are there from the first frame, so `font-display` has nothing to do (no fallback flash). One
that cannot be fetched is a build warning and a `next-native check` finding; its families draw in the next family of
the `font-family` list, as in a browser that could not load it. Web islands load the service's files themselves.

## Sign-in: OAuth / OpenID Connect

Keep the web's sign-in as it is: Auth.js (`signIn("github")`, from a Server Action or `next-auth/react`), Supabase's
`signInWithOAuth`, better-auth, a provider link. When a flow leaves the app's origin with a `redirect_uri` (or
`redirect_to`, `redirect_url`, `return_to`, `returnTo`) pointing back at it, the provider's pages open in a sheet in the
app (iOS: a page sheet, Cancel or swipe down; Android: a full-screen panel, ✕ or back). When the provider sends the
user back to the app's callback, the sheet closes and the app requests the callback itself, with its own cookies, so
the session cookie lands in the app and the page the callback redirects to renders natively, signed in, also after a
relaunch. Closing the sheet cancels the flow; a provider's error comes back as your callback reports it (Auth.js: its
error page). Password sign-in (Credentials) needs nothing: it never leaves the app. Other external links still open in
Safari / Chrome, `window.open(url)` too. The same holds inside web islands (a sign-in button that uses the DOM: its
`signIn()`, its form's Server Action, its links and `window.open`); its own requests share the app's cookies, and
when the flow returns to the page on screen its web islands load again, as a new page would on the web. Inside a web island,
Auth.js's default `callbackUrl` is the web island's own page (the provider returns to `/`): pass `redirectTo`.

### Sign in with Google / Facebook

Google and Facebook refuse sign-in in embedded web views (`Error 403: disallowed_useragent`). Their flows open in the
system's browser session instead: iOS `ASWebAuthenticationSession` (Safari's cookies: a user signed in to Google taps
Continue once), Android Chrome's Auth Tab (a Custom Tab where the browser has none). That browser does not have the
app's cookies, so the callback must come back to the app: add **one line** to the route file of your callback
(`@next-native/core/auth`; the web is unchanged, it acts only on requests the app marked):

```ts
// app/api/auth/[...nextauth]/route.ts (Auth.js)
import { handlers } from "@/auth";
import { withNativeSignIn } from "@next-native/core/auth";
export const { GET, POST } = withNativeSignIn(handlers);

// Better Auth (app/api/auth/[...all]/route.ts): withNativeSignIn(toNextJsHandler(auth))
// Supabase (app/auth/callback/route.ts):     export const GET = withNativeSignIn(async (request) => { … })
```

How it works: the app marks the flow (`state` gets `~nn-sign-in.<key>`; a Supabase `redirect_to` gets `nn-sign-in=1`); when the
provider's redirect reaches your callback in the system browser, the helper answers a redirect to the app's URL scheme
(`nn-<ios.bundleId>`, already registered) with the callback's query; the app then requests the real callback with its
own cookies, so your library's checks (state, PKCE, nonce) run unchanged and the session cookie lands in the app. Cancel,
a provider error, the app sent to the background mid-flow and a returning user behave as in the sheet. While the system
browser is up the page gets `visibilitychange` (hidden) + `pagehide`, then `visibilitychange` + `pageshow` (`persisted`)
when it closes; `onSystemSignInEnd(listener)` from `@next-native/core/auth` then says how the flow ended (`{ type: "success" |
"cancel" | "error", message? }`), e.g. to end a loading state. It never fires on the web, for sheet flows or in web islands. The Google
console needs nothing native: your **web** client, with the redirect URIs you already use
(`http://localhost:3000/api/auth/callback/google` in dev, your deployment's https URL). Which flows go to the system
browser, and the scheme, are `signIn` in next-native.config.json:

```json
{ "signIn": { "systemBrowser": ["accounts.google.com", "facebook.com", "appleid.apple.com", "provider=google", "provider=facebook", "provider=apple"], "scheme": "nn-com.example.app", "ephemeral": false, "callback": "scheme" } }
```

`systemBrowser`: hosts (and their subdomains) or query parameters (`provider=google`: Supabase's authorize URL) whose
flows need it, or `"all"`; the default is the list above, every other provider keeps the in-app sheet (no helper
needed). `ephemeral: true`: no shared Safari cookies on iOS (the user signs in every time, no "wants to use" alert).
`callback: "https"` (production, iOS 17.4+ / Chrome's Auth Tab): the session catches your https callback itself, no
helper and no scheme, but your domain must be associated with the app (`webcredentials:` + apple-app-site-association,
Digital Asset Links); built, not verified without a domain. `next-native doctor` names the sign-in library and whether
the helper is there; a provider that refuses the sheet anyway shows a hint on the dev overlay. Guide with the Google and
Facebook console steps: `docs/guides/sign-in-with-google.md`.

Limits: tested with a local OIDC server that refuses embedded web views the way Google does (Auth.js, Better Auth,
Supabase Auth with a local GoTrue) on an iOS simulator and an Android emulator, not yet with Google itself (needs a
Google client: the guide's last section). Passkeys: above (Sign in with Apple and other `form_post` callbacks:
below).


### Sign in with Apple

Apple's web flow ("Continue with Apple" through Auth.js, Better Auth or Supabase) works with the same line: Apple
answers with a POST (`form_post`), so such flows always open in the system browser, and the helper seals the posted form
for the app (only ciphertext crosses the app's scheme; the app replays it into your library with its own cookies).
For Apple's native sheet (Face ID) call `signInWithApple()` from `@next-native/core/auth` (Expo's credential shape and error
codes) and sign the user in on the server with the identity token (Supabase `signInWithIdToken`, Better Auth `idToken`,
Auth.js Credentials + `appleChallenges().verify`, the nonce a server-issued single-use challenge); set `"signIn": { "apple": true }` for the entitlement. On Android and
in browsers the same call runs Apple's web flow (`web: { clientId, redirectURI }`). Guide: docs/guides/sign-in-with-apple.md.
## Push notifications: `@next-native/push`

Install `@next-native/push` in the app's dependencies and rebuild. Subscribe in a client component and send
from a Node server. Keep APNs and FCM credentials on the server. Use a native component for notification and tap
listeners. Web islands can subscribe but do not receive those events. A simulated push only tests local handling.

See the [push API](../packages/next-native/skill/next-native/references/push.md) and [setup guide](guides/push.md).

## Tab bars: `@next-native/core/tab-bar`

Navigation follows your layouts. A link in page content normally pushes. A link in a retained layout normally
switches in place (modal routes, apps with
parallel slots, view transitions and hard navigations open a new screen whose layouts start again: LIMITS). A navigation to the page shown with other search params (`?q=`, filters,
`router.replace(`?page=2`)`) updates it in place, as in Next: its client components stay mounted (a search field keeps
its text and focus) and the page keeps what it shows until the new answer arrives. `router.replace()` or a `redirect()` to another page (the
home page after a login) uses the page transition and leaves no extra Back step. For app-style tabs, use the `TabBar` primitive (headless, Base UI style):

```tsx
// app/layout.tsx (a server component is fine)
import { HomeIcon, SearchIcon, ShoppingBagIcon } from "lucide-react";
import { TabBar } from "@next-native/core/tab-bar";

const tab = "flex flex-col items-center text-xs text-muted-foreground aria-[current=page]:text-foreground";

<TabBar.Root look="system" className="fixed inset-x-0 bottom-0 grid grid-cols-3 border-t bg-background">
  <TabBar.Tab href="/" match={["/category", "/product"]} icon={<HomeIcon />} symbol="house" className={tab}>Home</TabBar.Tab>
  <TabBar.Tab href="/search" icon={<SearchIcon />} symbol="magnifyingglass" badge={2} className={tab}>Search</TabBar.Tab>
  <CartButton /> {/* a client component: <TabBar.Action icon={…} badge={…} onClick={…}>Cart</TabBar.Action> */}
</TabBar.Root>
```

For tab selection, web, iOS and Android compare path segments. You can use `/café` or `/caf%C3%A9` in
`href` and `match`. A space matches `%20`. A plus sign stays a plus sign. An encoded slash (`%2F`) stays
inside its segment. Use the same Unicode form in both paths. This comparison does not change the URL of a request.

* **Web**: a `<nav aria-label="Tabs">` of next/link links. The current tab (its `href`, the paths below it, its `match`
  prefixes; `/` matches only itself; of several matching tabs the most specific, so `/tabs/inbox` is an Inbox tab's
  even when a Feed tab has `href="/tabs"`) gets `aria-current="page"` and `data-active`: style it with
  `aria-[current=page]:`. The Root only compares the tabs it finds among its children: render `TabBar.Tab` from a
  server component (a server wrapper is fine). A tab rendered by a `'use client'` component (a `NavTab` wrapper) is not
  compared with the others, so with nested hrefs (`/tabs` and `/tabs/inbox`) both would be current on the web; if you
  need such a wrapper, keep hrefs from nesting and claim other paths with `match`. In dev a console warning names the
  tabs when more than one is current. (Natively the router reads the whole bar, so this only affects browsers.)
  `className`/`style` can also be functions of `{active}` in client components; `render` replaces a part's element.
  `badge`: a count or text (`<span data-slot="tab-bar-badge">`) or your own element. It is plain Next: no native code.
* **Native, your look**: each tab keeps its own back stack. A tab shows its last screen at once (no request), the
  current tab goes back to its first screen when tapped (and to the top when it is there), the bar never moves. Any
  link or `router.push()` to a tab's first page selects that tab (it is never pushed inside another tab), other
  `router.push()` calls push in the current tab, and a deep link (`nn-<bundle id / application id>://<path>`, at launch
  or while the app runs, both platforms) opens in the tab its route belongs to; a cold launch
  on a page below a tab's first page gets that first page below it (back and a re-tap lead there). The same page with
  other search params (filters, `?q=`) updates in place, its client components kept, but adds a history entry, as on
  the web. Back restores the previous params. iOS disables the page swipe for a query-only entry.
  `TabBar.Action` is a button in the bar that never becomes the current tab (a cart opening a sheet).
* **Native, system look**: `look="system"` on `TabBar.Root` shows the iOS tab bar (UIKit's `UITabBar`) instead of your
  markup (Liquid Glass on iOS 26). Items take the label, the SF Symbol named by `symbol` (else your inline `<svg>` icon as a template image)
  and the badge; the tint is the current tab's CSS color. Browsers keep the authored bar.
* **iPhone Duo (iOS 27.1+)** places system tabs beside the status icons on the trailing edge. Keep the tab root
  in your wide layout and hide any separate web rail. To switch only on wide iOS foldables, put
  `[data-nn-platform="ios"][data-nn-device="foldable"] .dock { --native-tabbar: system; }` in your width query.
  With `viewportFit: "cover"`, center content between `env(safe-area-inset-left)` and `env(safe-area-inset-right)`.
* **Smaller on scroll**: add `minimize="on-scroll-down"` beside `look="system"` and scrolling down shrinks the bar to the
  current tab's button (iOS 26+, UIKit's own minimize behaviour), or slides it away on Android (Material's
  hide-on-scroll). It comes back as each platform brings it: on iOS when the page is back at its top or on a tap on
  the bar, on Android on the way up and at any navigation (the navigation rail never hides).
  `minimize="on-scroll-up"` minimizes on the way up (a chat read from the bottom), `automatic` leaves it to the platform,
  `never` turns it off. Keep the page's room for the bar in your CSS as before: the page does not move when the bar
  shrinks. On an iPhone the prop makes the bar UIKit's tab bar controller, decided at the first system tab bar of a
  launch (adding the prop in a running dev session counts after a relaunch). While a persistent sheet (a Drawer with
  `modal={false}`) rests on the bar, the bar stays whole on both.
* **Tab switch motion**: `native-tabbar-transition-none` (the new tab's content at once: iOS's default, a
  UITabBarController's), `-fade` (Material 3's fade-through, 450 ms: the old content fades out, the new one fades in
  growing from 92 %; Android's default, Material's choice for a navigation bar) or `-slide` (both contents move sideways
  by the tabs' order, on a short critically damped spring, like a pager) on `TabBar.Root`, with the system bar or your
  markup; `--native-tabbar-transition: none | fade | slide` in CSS. Only the tab's content animates: the bar, the
  layout's fixed boxes and its scroll position stay; a tab chosen mid-way starts from what is on screen. With iOS's
  Reduce Motion, fade and slide play as the fade without its growth; Android's animator scale 0 makes it instant.
  Browsers ignore it.
* **Screens without the bar**: the bar belongs to the layout that renders `TabBar.Root`, as on the web. Put it in a
  route group's layout and keep full-screen pages outside the group:

  ```
  app/layout.tsx            ← html/body, no tab bar
  app/(tabs)/layout.tsx     ← TabBar.Root here
  app/(tabs)/page.tsx       ← /          (Todos tab)
  app/(tabs)/settings/…     ← /settings  (Settings tab)
  app/(tabs)/todo/[id]/…    ← /todo/1    pushed inside the Todos tab: the bar stays
  app/completed/page.tsx    ← /completed pushed over the bar, full screen
  ```

  A link from a tab to `/completed` pushes it over the bar (the bar slides away with the tab's page, the system tab bar
  too, like UIKit's `hidesBottomBarWhenPushed` and Expo Router's stack screens above `(tabs)`); back and the back
  swipe return to the tab with its bar. On iOS, when the layouts above the swapped page draw nothing of their own around it (no
  in-flow, sticky or fixed box, no text; at any depth, so a push inside the tabs too), a push is UIKit's own (a UINavigationController: its push, pop and interactive
  back swipe, also the iOS 26 swipe from anywhere on the page); a layout with visible content of its own normally
  swaps the inner page in place. A back tapped while that push still animates lets the push
  finish, then shows the page below without an animation. A `TabBar` in `app/layout.tsx` is on every page. Opened cold
  or from a deep link, `/completed` shows alone (no bar, no back); a link from it into the tabs keeps it below them.
* **App only, or a different web navigation**: the platform variants (below) pick per platform in CSS, e.g. the bottom
  bar in the app and the app's own sidebar on the web:

  ```tsx
  <aside className="native:hidden">{/* the web's sidebar or hamburger menu */}</aside>
  <TabBar.Root className="fixed inset-x-0 bottom-0 hidden native:grid grid-cols-2">…</TabBar.Root>
  ```
* `navigationStyle="web"` keeps tabs as plain links in one history in the app too; `navigationStyle="app"` gives the
  web tab memory (a tab links to the last page seen in it). Defaults: `"app"` in the app, `"web"` in browsers. The prop
  name is provisional.

## When something breaks

Run `npx next-native check --all` after a Next build to see resolved client modules, shims and config
overrides. Run `npx next-native doctor` to check the app setup. Restart dev after changing
next-native.config.json. Test the interaction that failed in a release build on both platforms.

**Start with one leaf.** A widget that paints but ignores a drag may never throw. Keep its browser
dependency, state and handlers inside a client file. Its WebView has its own React tree. Avoid wrapping
the whole layout or relying on a parent context that contains functions.

```tsx
"use client"
"use web"
import { Map } from "pigeon-maps"

export default function StoreMap() {
  return <Map height={300} defaultCenter={[38.72, -9.14]} defaultZoom={12} />
}
```

**Select the narrowest override.** The following lines are independent examples in next-native.config.json.

```json
{
  "dom": {
    "web": ["@fluent/react"],
    "native": ["./app/chart.tsx"],
    "browser": ["./lib/analytics.ts", "@acme/*", "!@acme/ui", "!@sentry/*"],
    "unshim": ["sonner"],
    "webOnError": ["./app/translation.tsx"]
  },
  "aliases": { "@acme/geo": "./native/geo.ts" },
  "serverUrl": "https://example.com",
  "routes": { "/map/**": "browser", "/map/edit": "push" }
}
```

| Symptom | Choice | What to verify |
|---|---|---|
| A package needs a real browser everywhere | `dom.web` selects its consuming component or a local file, even with automatic fallback off | Check the boundary size. Explicit web beats a built-in shim, an optional DOM rule, `dom.native` or a false-negative scan. |
| Automatic detection moved working code to web | `dom.native` suppresses findings for the module or selected component | Exercise every affected path. This adds no DOM APIs. Remove any stale web decision from `next-native.web-islands.json`. |
| SDK fails while loading | `dom.browser` binds the runtime's limited browser globals. Prefix with `!` to opt out even for built-ins. Last match wins. | Check readiness and delivery. A binding cannot add browser layout or input. |
| A native package adapter is wrong | `dom.unshim` uses the installed package with normal DOM analysis | Check the published exports and behavior. Framework internals such as React and Next keep their runtime adapters. |
| Need a custom implementation | `aliases` replaces native imports. A `.native.tsx` sibling replaces a local component. | Match the original exports. The ordinary Next build and the web island use the web implementation. |
| Only some initial renders throw | `dom.webOnError` ships a web copy of a client entry and retries that mount once | Check the warning, the successful native case and the added web bundle size. |
| The whole workflow needs a browser | `routes` with `"browser"` or `<Link href="/map" data-native-presentation="browser">` | Check Back, browser sign-in, and direct launch separately. |

Selectors use an exact package name (including subpaths), a scope such as `@acme/*`, or a project-relative
file with extension such as `./lib/analytics.ts`. Use a file for `webOnError` and a package for `unshim`.
For aliases the longest matching import wins at a slash boundary. Subpaths keep their suffix. A relative
target starts at the app root. An alias runs before package shims, so apply any further rules to the replacement.

**Retry limits.** Name the client module a Server Component renders. Wrap nested JSX in a separate client
entry if needed. A first-render failure retries once with the same props in a web island. Client pages
still receive promises for `params` and `searchParams`. Development logs the original error and stack.
Release reports the module, export and recovery advice without the exception text. Other instances still
try native. After a successful commit, render errors follow the usual component and segment boundaries.
The retry adds no persistent rule. Next navigation signals, effects, events, async rejections and bundle
startup failures are outside this retry. In a module with both web and native exports, only native
entries need a retry. The web exports stay on web.

**Full page.** With a compatible shell, a soft in-app navigation opens the ordinary HTTP(S) page in the
system browser, preserving the base path, query and fragment. The app stack stays where it was. The browser
has a separate session and no native bridge. Release needs a server URL. A more specific `push` rule keeps a
route in the app. A cold launch, a hard deep link and a form submission still need a working app route.
The route still participates in builds.

For a native view or module, rebuild the shells. OTA can distribute compatible JS changes. For a dependency
fix that must also reach the website, see the [patch-package and pnpm patch walkthrough](../packages/next-native/skill/next-native/references/when-something-breaks.md#6-native-integrations-and-dependency-patches).
Pin the dependency, commit the patch with its manifest and lockfile, and verify a clean install before shipping.

## Route presentation styles: sheets and full-screen modals (`routes` in next-native.config.json)

A route can open natively as a sheet or a modal instead of a pushed card, without new code: name it in
next-native.config.json. The web build is untouched (it shows a normal page).

```jsonc
"routes": {
  "/login": { "presentation": "fullScreenModal" },          // over everything (the tab bar too), no swipe down
  "/onboarding/**": { "presentation": "fullScreenModal" },   // ** any depth; [id], [...slug], [[...slug]] as in app/
  "/onboarding/done": "push",                                // the most specific pattern wins: a normal push
  "/filters": { "presentation": "formSheet", "detents": ["50%", "fit", "large"], "grabber": true, "cornerRadius": 24 },
  "/photo/[id]": { "presentation": "transparentModal" }      // over the screen, clear: the page's CSS draws card + backdrop
}
```

* **Detents** (formSheet): fractions or percentages of the sheet's largest height (`0.5`, `"50%"`, `"medium"` = 50 %),
  `"fit"` (the page's content height, measured again when it changes, at most `large`) and `"large"`, any combination;
  the first one is where the sheet opens; drag between them, swipe down to close. On iPad (regular width) a formSheet
  is a centred form sheet.
* **Per link**: `<Link href="/filters" data-native-presentation="form-sheet" data-native-detents="50%,fit">` (also
  `full-screen-modal`, `transparent-modal`, `push`); the browser ignores data attributes. It works on a `<Link>` in a
  server or a client component, with a `#fragment` too, and is that link's own navigation's only: a `router.push()`
  from a button inside the link follows `routes`, unless it goes to the link's own path while its event is handled
  (its effects and microtasks too; after a timer or a fetch it follows `routes`).
* Each presentation is a **history entry**, as on the web: Back, `router.back()` and a link back close it,
  `router.forward()` opens it again in the same presentation; the URL and
  `usePathname` are the route's; a fullScreenModal or transparentModal closes only that way (Android's system Back
  too). What it shows is the route's segment below the layouts it shares with the page shown (what a push would
  bring): a page inside the tab layout opens without the tab bar in the sheet; the page under it stays, its client
  components on their own URL. A link inside it to another route of the same style opens in the same sheet; any other
  route opens above it, and Back brings the sheet back.
* **Limit (Android)**: the presented route is a screen of its own, so client state in a layout it shares with the page
  under it (a context provider in `app/shop/layout.tsx` that a `/shop/filters` sheet sets) is that screen's copy: the
  sheet sees what it sets, the page under it does not. iOS (and the web) share it. A store outside React (a
  module-level store such as zustand's, `localStorage`) is shared on both: every screen's client components run in one
  JavaScript engine.
* A cold launch or a deep link shows the route as a normal screen (`"overInitial": true`: presented over the page
  shown; at a cold launch over `initialRoute`).
* A `window.navigation` `navigate` listener that cancels traversals keeps the sheet up: a drag, a tap on the dimmed
  page and Back ask it first. A drag's lift is no user activation (Chrome's rule against traps), so after one cancel a
  second drag closes it.
* Not yet: in a presented route (and in `@modal` sheets) an
  `aspect-ratio` box stretched in a column flex collapses to 0 height on iOS, and `env(safe-area-inset-top)` is the
  window's inset (a gap above a safe-area header); on iOS a sheet under another presented route reads the page's URL
  while covered; a link a web island draws follows `routes`, not its own attribute; a bad `grabber` / `cornerRadius`
  value is dropped without a warning.
* Next's own modal pattern (`@modal` + an intercepting route) keeps its page sheet; naming the route in `routes` gives
  that sheet the style instead.

## App icon and name

The installed app's icon comes from what your Next app already has for the web, as a phone's browser puts it on the
home screen: iOS takes `app/apple-icon.(png|jpg)` (Mobile Safari's apple-touch-icon), else your Web App Manifest's
largest `icons` entry, else `app/icon.*`; Android takes the manifest's `maskable` icon (full bleed in the launcher's
shape), else its largest icon, else `app/icon.*` / `app/apple-icon.*` (on white in the launcher's shape, as Chrome shows
an installed web app's). A generated `icon.tsx` / `apple-icon.tsx` counts once `next build` prerendered it. The name
under it is `next-native.config.json` `name`, else the manifest's `short_name`, else its `name`. `"icon"` in the config
overrides the files (one path, or `{ "ios": …, "android": … }`; PNG, JPEG, WebP, ICO or SVG, square, 1024 px is best).
iOS icons have no transparency: a transparent part is white. Nothing found: next-native's placeholder on Android, no icon on iOS (set
one before `build ios --archive`: a store build needs an icon).

Debug builds, the dev client of `dev ios|android` (and `run` without `--release`, `build --debug`), are named
"<name> Dev" and get a small DEV badge on the icon (iOS: drawn into the debug build's asset catalog only, white without an
icon; Android: a layer over the launcher icon's foreground), so the home screen tells them from the release app with the
same id. `"devAppName": "Acme (dev)"` names them, `"devAppName": false` keeps the release name, `"devIconBadge": false`
keeps the plain icon. Release builds (`build`, `preview`, `run --release`) are never changed.

## Orientation

Phones run your app in portrait. Your Web App Manifest's `orientation` (`app/manifest.ts` or `app/manifest.json`,
read after `next build`) changes that for the whole app: `landscape` (either side), `any`, a fixed one such as
`landscape-primary`. iPads and tablets always turn freely, in every window size.

One page can lock itself with the web's own API, unchanged:

```tsx
"use client";
import { useEffect } from "react";

export function Landscape() {
  useEffect(() => {
    screen.orientation.lock("landscape").catch(() => {}); // a game, a video wall
    return () => screen.orientation.unlock();
  }, []);
  return null;
}
```

* The lock belongs to the page that made it. Another page that opens over it (a push, a tab, a modal route) has its
  own lock, or the app's default. Back on the page, its lock applies again. Dialogs, popovers and sheets of your
  components keep the page's lock. `unlock()` gives the page the app's default back. The same page with other search
  params (`router.replace("?x=1")`, a push of `?x=2`) keeps its lock. A page's own `unlock()` in its effect's cleanup
  never touches the page shown next: when it runs, the page has already left (back, a replace, a push over it).
* `lock(type)` takes `portrait`, `landscape`, `portrait-primary`, `landscape-primary`, `landscape-secondary`,
  `portrait-secondary` (Android only: iPhones have no upside-down portrait), `natural` (portrait on a phone) and
  `any`. It locks even when the manifest says portrait. The promise resolves once the screen has turned. Another
  type gives a TypeError, and a later `lock()` or `unlock()` rejects a lock that is still waiting with AbortError.
* `screen.orientation.type` (`portrait-primary`, `landscape-primary` = the phone turned counter-clockwise, …),
  `screen.orientation.angle` (0, 90, 180, 270), its `change` event and window's `orientationchange` work as in Chrome.
  `matchMedia("(orientation: landscape)")`, Tailwind's `landscape:` and `resize` follow the turn.
* On iPads, tablets and in Android's split screen, `lock()` resolves and changes nothing: the system turns those
  apps freely (iPadOS 26, Android 16), and Safari on an iPad has no lock at all.
* A fullscreen video (`requestFullscreen()`, the controls' fullscreen button) turns freely on iOS, as in Safari. On
  Android it turns to landscape when the video is wide. When it closes, the page's lock (or the default) applies again.
* TypeScript's DOM types have no `lock()` (Safari has none): `(screen.orientation as any).lock("landscape")`, or
  declare it once.

## Splash screen

What the app shows while it starts comes from your **Web App Manifest**, as an installed web app's splash does in
Chrome: `background_color` and your largest `icons` entry. Nothing else to do: `next-native build` makes iOS's launch
screen and Android's SplashScreen of them, and the first frame, your prerendered page, ends it.

```ts
// app/manifest.ts
export default function manifest(): MetadataRoute.Manifest {
  return { name: "Acme", background_color: "#F5F3FF", icons: [{ src: "/logo.png", sizes: "512x512", type: "image/png" }] };
}
```

`next-native.config.json` `splash` overrides it (paths are relative to the app):

```jsonc
"splash": {
  "image": { "light": "public/logo.png", "dark": "public/logo-dark.png" }, // or one path; false: no image
  "imageWidth": 120,                                     // points / dp; the height follows the image
  "backgroundColor": { "light": "#F5F3FF", "dark": "#0B0B1A" }, // any CSS colour, or one for both
  "until": "content",          // "first-frame" (default) | "content": keep it until a dynamic home is ready
  "timeout": 3000,             // ms: the longest "content" waits (then the page shows its loading.tsx)
  "animation": "splash/intro.json", // an intro: Lottie JSON, animated WebP/PNG/GIF, or a short muted mp4
  "exit": "zoom",              // "none" | "fade" (default after an intro) | "zoom"
  "android": { "animatedIcon": "splash/icon.xml", "brandingImage": "public/brand.png" }
}
```

* **Animated intros** continue the launch screen seamlessly: the OS's launch screen is a still picture, and the intro
  starts on it in the first frame, so make the intro's first frame the launch image (same logo, size and colour). A
  Lottie file links Lottie into your app only then (iOS: lottie-ios, built once on your Mac, ~50 s; Android:
  lottie-android's drawable, +135 KB); images and videos use the platform's decoders.
* **Your own markup**: `<Splash.Root>` from `@next-native/core/splash` in the root layout draws a CSS (or Motion) intro over
  the first frame, above everything, until its animations end (`until="animation"`), the content is ready
  (`until="content"`) or a client component calls `Splash.done()` (`until="done"`); `exit` and `timeout` as above. On the
  web it renders nothing (`web` shows it at every load, `web="once"` once per visit).

  ```tsx
  import { Splash } from "@next-native/core/splash";
  <Splash.Root exit="zoom" className="fixed inset-0 grid place-items-center bg-[#F5F3FF]">
    <div className="size-[100px] rounded-[24px] bg-violet-700 animate-[pop_1.2s_linear_both]" />
  </Splash.Root>
  ```
* **Android 12+** shows the icon in a 192 dp circle (corners beyond it are cut) and may end an animated icon early
  when the app is fast; `android.animatedIcon` is an AnimatedVectorDrawable XML (up to ~1 s).
* **iOS caches launch screens**: after changing the splash, delete the app from the simulator or phone once.

## Safe areas and the status bar

**Tip: one page for the browser and the app.** No code change is needed between Safari / Chrome and the app: size
full-screen pages with `h-dvh` and pad what is pinned near an edge with `env(safe-area-inset-*)`. In the browser the
insets are 0 (the browser keeps the status bar and its toolbar); in the app, edge to edge with `viewportFit: "cover"`,
they are the status bar / Dynamic Island and home indicator heights.

The web's rules, from your route's `viewport` export:

```tsx
// app/layout.tsx or a page
import type { Viewport } from "next";
export const viewport: Viewport = {
  // To draw behind the clock instead, use viewportFit: "cover" and pad the controls.
  themeColor: [{ media: "(prefers-color-scheme: light)", color: "#fff" }, { media: "(prefers-color-scheme: dark)", color: "#0a0a0a" }],
};
```

* **Default** (no `viewportFit`): as in Safari, the page is inset by the safe area and `env(safe-area-inset-*)` is 0.
  Content scrolls under the status bar unchanged; a `sticky top-0` bar extends its background up into it.
  The space under the status bar and the home indicator takes your page's own top and bottom edge (its color, gradient
  or backdrop picture), without any setting; give the page's outermost element the background
  (`<main className="min-h-dvh bg-…">`). A page that is taller than the space between the bars only by a last padding
  or a background that ends under the home indicator does not scroll.
* **`viewportFit: "cover"`**: edge to edge, and `env(safe-area-inset-*)` is the live safe area (Dynamic Island, home
  indicator, rotation). Keep your bars clear of it: `pt-[env(safe-area-inset-top)]` on a sticky header (its background
  reaches the top of the screen, its content stays below the island), `pb-[max(env(safe-area-inset-bottom),0.75rem)]`
  on a bottom bar. With the keyboard up the bottom value is only what the keyboard leaves of the strip (0 on a phone), so
  that bar rests 12 px above the keyboard, as in Chrome.
* **`themeColor`** paints the strip unless you use `cover`. Explicit `color-scheme: dark` or
  `light` on `html` selects the matching variant on both platforms. Otherwise the system
  scheme chooses. The clock and icons use contrast with the strip or page background.
  For an image under the clock, check readability yourself.
* **Document sheets** inset the viewer inside the rounded corners on iOS and around system
  bars and cutouts on Android. This applies to files opened from links. For route sheets
  and drawers, check [presentation limits](LIMITS.md#navigation-and-app-shell).
* **Edge effect**, opt-in: `native-edge-soft` / `native-edge-hard` on `<html>` or `<body>` (`--native-scroll-edge`)
  turn on iOS 26's scroll edge effect under the status bar; without them it stays off, also on iOS 27, which draws a
  soft one by default (`native-edge-none` chooses none). It shows only once the page has scrolled from its rest
  offset (not at rest, not under a sticky bar that bleeds into the status bar), and all at once: UIKit's effect has no
  intensity, so a hero image under the status bar shows it appear as soon as it moves. Android (any version): `soft` is
  a scrim in the page's background colour, nearly opaque behind the clock and fading out just below the status bar,
  `hard` an opaque strip of that colour, both fading in over the status bar's height of scrolling (Android's own
  3-button navigation bar does the same with its translucent scrim; no blur). Unset, Android draws nothing there either:
  the content shows behind the clock, as in Chrome. Dev builds
  log a hint when content
  scrolls under the status bar with none of these chosen.
* **Keyboard**: `env(keyboard-inset-height)` is the keyboard's height while it is up (Chrome's VirtualKeyboard value):
  `fixed bottom-[env(keyboard-inset-height)]` keeps a message bar on top of it, moving with the keyboard.
  Or set `viewport: { interactiveWidget: "resizes-content" }` (Next's `viewport` export) to shrink the layout viewport
  to the keyboard, as Chrome for Android: the header stays, `100dvh` and the fixed layer end at the keyboard, frame by
  frame with its animation (a list at its end keeps it; on iOS dragging a list pulls the keyboard down with the finger).
  Without it the visual viewport pans, as Safari and Chrome do.

## Pushes under a layout: the slide or a whole screen (`data-native-push="screen"`)

A link in the changing page usually pushes a history entry. A link in a retained
menu can switch sections. The history entry and its visual transition are separate decisions.

* On iOS a normal push opens a UIKit screen if the retained layout only wraps the changing page.
  A header drawn by that layout normally keeps the page in the same controller. Automatic motion
  then swaps the content in place. The system tab bar is outside the page. A custom bar can count as shared content.
* Android normally swaps in place when the changing area fills only part of the screen or the layout
  keeps content in the page flow. Scrolling past a shared header leaves that choice unchanged.
  A full-screen area with only wrappers around it slides.
* A full iOS push supports swiping Back. An automatic inner swap keeps history and disables the iOS page swipe.
  Give users a visible Back button that calls `router.back()`. For direct entry without history, link to a known
  parent. Android system Back returns from a swap without a preview.

For a layout whose markup around `{children}` scrolls with the page (a large title, a back link, an intro) the native
look is a **whole new screen**: put `data-native-push="screen"` on an element of the layout (its `<main>`), and on iOS a
push under it is UIKit's push of the whole screen, with UIKit's back swipe; the new screen draws the layout again at
its top, the screen below keeps its scroll.

```tsx
export default function SectionLayout({ children }: LayoutProps<"/settings">) {
  return (
    <main data-native-push="screen">
      <SectionBack first="/settings" href="/" label="Home" />
      <h1>Settings</h1>
      {children}
    </main>
  );
}

// section-back.tsx: drawn on every pushed screen, so on a pushed page it goes back one screen
"use client";
export function SectionBack({ first, href, label }: { first: string; href: string; label: string }) {
  const path = usePathname();
  const router = useRouter();
  if (path === first) return <Link href={href}>‹ {label}</Link>;
  return <button type="button" onClick={() => router.back()}>‹ Back</button>;
}
```

The layout is not rendered or fetched again and stays one React tree, so its state is kept (Next's promise). The
trade-off is what that state looks like: the same instance shows on the new screen, so a field you typed in, a
running timer or a playing video in the layout appears on both screens, and the screen that leaves is a still
picture during the back swipe. Keep the automatic layout behavior for fields, sticky bars and sidebars.
If the header must move with each page, reuse the header component inside the pages.
A back link in the layout is drawn on
every pushed screen, so on a pushed page make it go back one screen (`router.back()`, `SectionBack` above), not to a
fixed `href`. `next-native check` lists
the layouts where the attribute fits, and the dev inspector and agent tree show the same hint on the layout's element
(`native.push`, iOS).

Android ignores this attribute and applies the usual motion rule.

### The motion of the swapped page: `--native-segment-transition`

Each layout picks how the pages it swaps come and go, on the element that wraps `{children}` (inherited like any custom
property, so one on `<html>` sets the app's default):

See [segment transitions](../packages/next-native/skill/next-native/references/styling.md) for all values.
Without an explicit transition, inner pages swap in place and whole pages slide.

```tsx
export default function SettingsLayout({ children }: LayoutProps<"/settings">) {
  return (
    <div className="flex">
      <SettingsSidebar />
      <div className="flex-1 native-segment-transition-fade">{children}</div>
    </div>
  );
}
```

Set `data-native-back-swipe="on"` or `"off"` on the wrapper to control the iOS swipe and Android Back preview.
`auto` follows layout regardless of animation. Omitting it retains legacy slide-only behavior for one minor release.
With `fade` or `none` iOS animates inside the layout (`data-native-push="screen"` and pages whose
layouts draw nothing around them take the slide's path only). A View Transition (React's `<ViewTransition>`,
`view-transition-name`) wins over all three. Reduced motion (iOS Reduce Motion, Android's
animations off) turns `fade` into `none`; the slide stays the platform's push, which both keep:
`motion-reduce:native-segment-transition-none` stills it too. Variants work (`ios:native-segment-transition-fade`);
browsers ignore it. Tab switches have their own property (`--native-tabbar-transition`).

## Back, forward and page state

Going back shows the page as it was left (its client state, fields, scroll position): the native stack keeps it. With
`cacheComponents` in next.config, Next 16 also keeps the state of a page *left* by going back, for forward or a link to
it, for the last 3 pages per layout level (hidden `<Activity>`s); the app does the same with the same rules:
the page comes back as it was and re-renders with the
navigation's data (opened again by a link, a kept page whose `loading.tsx` / `<Suspense>` holes hold client state shows those holes'
fallbacks over its hidden kept content until the page's whole answer arrives, then renders over it with the client
state kept). Without `cacheComponents` such a page
starts fresh, as on the web. Kept
pages are freed on a memory warning (iOS) / `onTrimMemory` (Android) and on a new deployment.

Android's Back reaches web islands as Chrome for Android's close request: it closes the newest open `<dialog>` whose
`closedby` allows it (a modal one by default), an auto popover, or what a `CloseWatcher` takes (Base UI's Drawer), before
the screen goes back; a page that removed the element meanwhile, or no page, lets the same Back go on.
iOS has no Back button.

## Instant taps

A tap can show a ready page or loading state from a prefetch or the app bundle. If the router cannot render
it yet, the current page can stay visible. For a push with no loading state expected, the generic spinner
appears after 150 ms if the wait continues. Both platforms can skip the spinner when they expect a
`loading.tsx` from the stream. If a parent is still pending, this can leave the old page visible without
feedback. Use `useLinkStatus()` inside the link or the app's `useTransition` for custom feedback.
Compare the first tap and a repeat tap on the same link in the browser and in a release build.

* **Prefetching.** Links prefetch as `next/link` does on the web (the links on screen, a pressed one first): a default
  link the route's shell, `prefetch` the whole page, `prefetch={false}` none; `router.prefetch(href)` for a
  `router.push` from code. Next 16.5's kinds work too: `prefetch="shell"` is the default, `prefetch="prefetch"` (or
  `{kind: "prefetch"}`) is `prefetch={true}`, and `prefetch="navigation"` asks for the page as a navigation would
  (`Next-Router-Prefetch: 4`). A static answer that would still need a runtime request keeps only its shell, as 16.5's
  router does. Next's `staleTimes` decide how long a prefetch lasts. To turn link prefetching off for the whole app,
  set `"prefetch": { "links": false }` in `next-native.config.json`: every link (tab bar links and `next/link` inside a
  web island too) then behaves as `prefetch={false}`, so a page's data is fetched on the tap. `router.prefetch(href)`
  still works. In dev nothing is prefetched, as with next dev; the dev prewarmer compiles linked pages anyway, and
  `dev --no-prewarm` turns that off.
* **Tabs made ready ahead (opt-in).** `"prefetch": { "tabs": true }` goes beyond Next.js on the web. Once the launch
  has settled and no finger is on the screen, each tab not visited yet is prepared, one at a time. Android renders its
  first page hidden. iOS evaluates its client modules and requests a page that has dynamic holes. A first visit then
  shows the page as a revisit does: Redmi 15C Holdings 226 → 86 ms; iPhone Assistant, a page with a hole, 230 → 36 ms.
  The cost: on a Redmi 15C, about 10 MB more memory and about 0.3 s more CPU per
  launch. A tab whose page has dynamic holes also sends one request after launch, even if the user never opens that tab. Off by default.
  It is skipped in battery saver / Low Power Mode, on a low-memory device and for pages with web islands. A tab whose
  link sets `prefetch` itself (`false`, `"auto"`, `"shell"`) is never prepared. It works whether `links` is on or off.
* **Baking.** `bake` in `next-native.config.json` embeds prerendered pages in the build (`"shells"` by default: static
  shells and App Shells; a list adds complete pages; `"launch"`, `"all"`: "What a release build embeds"): they show
  without a request.
* **`loading.tsx`.** A route's `loading.tsx` is embedded with the app (one prerendered page per route with a loading
  state). It can show before the page streams in if its parent layout is ready. Give every page that reads data
  per request one (or a `<Suspense>` around its slow part); the starter's Notes and detail pages have one. With Cache
  Components every page has a static shell that streams first, so this matters most for pages rendered per request
  without it.

`npx next-native check` and `doctor` list the routes a tap from their parent page would wait on for their whole
render (rendered per request, no `loading.tsx` beside the page or in its parent directory: a root `loading.tsx` does
not show for a tap from `/orders` to `/orders/1`; after a `next build`, a hint, never an error), and in `dev` the dev button shows a hint ("A tap
waited 840 ms on /orders/[id]", with the `loading.tsx` to add) and the terminal says it once per route, when a tap
waited more than 300 ms with nothing to show on such a route (next dev's compiles are not counted).
If the build prerendered paths for a dynamic route, the list omits that route. Other parameter values
can still wait for a server render when Next allows a fallback.

## Pending navigations (`useTransition` + `router.push`)

An app's own pending indicator works as on the web: `const [isPending, startTransition] = useTransition();
startTransition(() => router.push(href))` (or `replace`, `back`, `forward`; either callback body) keeps `isPending`
true until the destination commits (its content or its own `loading.tsx` / Suspense fallback is on screen), so a
spinner on the tapped row or a dimmed list shows while the old page stays (a dynamic page without `loading.tsx` waits for
the server, as in Chrome). A `router.push` to a dynamic route with a `loading.tsx` (a list's rows, no `<Link>` to
prefetch) shows that loading state at once once any page of the route has shown in the session (the runtime keeps it per
route, when no layout between the dynamic segment and the loading.tsx reads params); the first such push keeps the old
page until the server's first rows, without the generic spinner. Its layouts
carry server data (the signed-in user), so an action that sets cookies or revalidates, or `router.refresh()`, drops the
kept states, as Next drops its cache. A `'use client'` page that suspends with no `<Suspense>` or `loading.tsx` above it (`use()`
of data in the page itself) keeps the navigation pending until it renders: on Android the old page stays on screen,
on iOS the page is pushed and its part shows once its data arrives; a later `push` / `replace` supersedes it, as in
Next. With a `<Suspense>` or `loading.tsx` above it, the page shows at once with
that boundary's fallback until the component renders (`use()` of a promise a server component passes it: the fallback
until it settles, error.tsx if it rejects), as in Chrome; a boundary in a
layout the navigation keeps holds the old page instead, as Chrome. A push to a modal (intercepted) route and a navigation to another URL of the page shown
(`router.replace("?q=" + text)` of a search field) stay pending until they show, on both platforms. Not yet:
`startTransition(() => router.refresh())` stops pending at once.

After a link's prefetch a navigation asks only for the segments the app lacks, often the page alone (as Next). Such
an answer has no layout above the page; natively it is laid into the layouts shown as they would render it: `redirect()` is followed,
`notFound()` / `forbidden()` / `unauthorized()` show the nearest `not-found.tsx` (…), a thrown error the nearest
`error.tsx`, `loading.tsx` stays, in one request as Next; a request never starts below a segment's `template.tsx`. A
link to the URL shown asks for the page only, or for the whole route when it has parallel slots or the page has a
template (Next refetches every slot's page; natively the layout renders again too).

## `basePath` and a `'use client'` root layout

An app with next.config `basePath: '/docs'` works as on the web: routes, `next/link`, `router.push`, `redirect()` and
`usePathname()` stay without it, every request the app makes (pages, prefetches, Server Actions, images, `public/`
files) goes below it, rendered links carry it (`<a href="/docs/about">`), and in client components `location.pathname`
has it. A launch route or deep link may be given either way (`/docs/about` or `/about`). Updates by deployment (OTA)
download below it too. A `'use client'` root layout's `<html>` / `<body>` are the document's own, as React DOM
makes them: their attributes (`className="dark"`, `lang`, `data-theme`) apply to `:root` and `html.dark` rules and
`document.documentElement` reads them.

## Fixed limits (not configurable)

Numbers the runtime and CLI decide by that change what an app does; none has a setting. The 64-row list rule is in
"Long lists".

| limit | what it changes |
|---|---|
| 128 rows | one JS read or scroll of a native virtual list's row measures at most this many rows not measured yet; rows past them answer with the estimate, the next call goes on |
| 32 rows | rows of a native virtual list built because JS asked about them stay built until the task ends, at most this many (the earliest freed first) |
| 24 rows (iOS) | a block box that scrolls itself, whose own children are 24+ rows with a height in px, builds rows near its viewport only |
| 256 items | a client component's prop that is a list of plain data this long stays JSON text natively (JS gets the same values) |
| 12 pages | web islands off screen get a WebView page, nearest first, up to 12 pages in all; the rest wait until they come near |
| 2,000 rows | a server list longer than this that changed is replaced whole instead of compared row by row (a refresh, a Server Action) |
| 50 visits | the back / forward cache of visited pages keeps 50 (expired first), as Next's LRU |
| 4 prefetches, 10 s | at most 4 link prefetches at once; one that got no payload is not retried for 10 s (Next's backoff) |
| 50 files | `` new URL(`./x/${name}.png`, import.meta.url) `` in a web island lists the matching files when there are at most 50, else resolves at run time |
| 32 levels | a React context value deeper than this cannot cross to a web island as data (the provider is re-created in the page) |
| 20 s | `dev android` waits 20 s for the app's hello; a cabled iPhone's tunnel wake 20 s |
| 240 s | `dev` / `build` wait for an Android emulator to boot (`NN_EMULATOR_BOOT_TIMEOUT` changes it) |

## Device kind and posture

Use CSS widths and container queries for layout. Use device kind for a Pencil tip, foldable
instructions or analytics. A tablet in split view can be narrower than a phone in landscape.

```tsx
'use client'
import { device, useDevice } from '@next-native/core/platform'

export function CameraHint() {
  const { kind, posture } = useDevice()
  return <button onClick={() => console.log(device.kind)}>
    {kind === 'foldable' && posture === 'closed' ? 'Open for a larger preview' : 'Preview'}
  </button>
}
```

`device` gives live, read-only properties. `useDevice()` returns a stable, read-only snapshot and
renders again when a field changes. Both have type `Device`. The two platform entry points export
`Device`, `DeviceKind` and `DevicePosture`.

| `kind` | How the app identifies it |
| --- | --- |
| `phone` | iPhone or Android below 600 dp smallest width at launch |
| `tablet` | iPad or Android from 600 dp smallest width at launch |
| `foldable` | Recognized Duo, UIKit hinge, Android hinge sensor feature or WindowManager fold. Takes priority over phone and tablet, including on the cover display once identified. |
| `desktop` | Mac Catalyst or an iOS app running on Mac. Platform remains `ios`. |
| `web` | Any ordinary browser, including Safari on iPad, and the web build during SSR |
| `unknown` | Older native binary without hints or unrecognized idiom |

Optional `model` is `'iphone-duo'` only for the recognized hardware family. Optional `posture` is
`'open' | 'partially-open' | 'closed'`. UIKit supplies hinge updates on iOS 27.1 or later with a
supporting SDK. Android maps flat and half-opened folds to open and partially-open. With no visible
fold it omits posture. A device without a reported hinge or fold falls back to smallest width.
Android's viewport segments and `navigator.devicePosture` keep their browser meanings.

With `@next-native/core/tailwind.css`, `phone:`, `tablet:`, `foldable:` and `desktop:` compose like
`ios:tablet:block`, `android:foldable:dark:text-white` and `not-phone:hidden`. The app sets
`data-nn-device` on the root, including in mounted web islands. Ordinary browsers match no positive device variant.

In a Server Component use `requestDevice(await headers())` from `@next-native/core/platform/server`
with `headers` from `next/headers`. It accepts the same sources as `requestPlatform` and returns
a `Device` for that request. The app supplies hints on its own origin before client JS runs.
Static exports and baked shells lack request data. Use a request-time component inside Suspense
with Cache Components. A later hinge reading updates client subscribers and future requests.
Hints are untrusted. Keep `X-Next-Native` in shared cache keys when content varies by device.
See [web and app differences](guides/web-and-app.md).

## Platform differences

Native and web look the same by default. When something must differ:

* **CSS**: the `ios:`, `android:` and `native:` variants of `@next-native/core/tailwind.css` (`hidden native:flex`,
  `ios:pb-4`, `native:hidden` on a "get the app" banner). The variants are inert on the web.
  They combine with every other variant (`ios:dark:…`), and
  `not-ios:` / `not-android:` / `not-native:` work too (`not-native:` = the browser only). Web islands (`"use web"`)
  run in the app, so the app's platform variants match inside them as well.
* **Liquid Glass**: the `glass:` variant applies where `native-glass` / `native-glass-clear` render as real Liquid Glass
  (iOS 26 and later, unless Reduce Transparency is on: glass is a solid fill then, and `glass:` follows the setting
  live). Use unprefixed classes for the fallback (`bg-[#1e1b3a] text-white native-glass glass:bg-white/40
  glass:text-[#1e1b3a]`). `ios:` would also hit iOS 17 and 18, which draw the CSS. `not-glass:` is the default look
  only. Web islands draw no native materials, so `glass:` never matches inside
  them.
* **Logic** (client components): `import { platform, isNative } from "@next-native/core/platform"`: `'web' | 'ios' |
  'android'`, a build-time constant (`'web'` in Next's build, the shell's value in its islands bundle, so other
  platforms' branches are dropped). For in-app purchase vs Stripe, a push-permission flow, analytics. The DOM scan
  reads the constants too: DOM code in a branch they rule out natively (`if (!isNative) { canvas… }`, `isNative ? … :
  …`, `if (isNative) return …;` and what follows but
  function declarations, which hoist, `platform === "web"`) keeps the file native, in release and dev
  (only names imported from `@next-native/core/platform`; `platform === "ios"` is live on iOS, so it still counts). Dev builds warn
  when a `platform` check only picks a className or a style: use the variants for that. `appVersion` / `appBuild` from
  `@next-native/core/platform` are the installed binary's version and build (next-native.config.json `version` / `build`),
  null on the web; an update over the air keeps them.

* **Modal dialogs** (`<dialog>` opened with `showModal()` or `command="show-modal"`): the page behind stays still. A
  pan on the backdrop or on the dialog never scrolls it, on iOS and Android, where Chrome scrolls the page (`inert`
  blocks taps, not scrolling). The backdrop covers the whole screen, under the status bar, the home indicator or
  navigation bar, and over a `look="system"` system tab bar (which takes no taps while the dialog is open), as a
  native modal presentation and an installed web app (`viewport-fit=cover`) look; the dialog itself stays in the safe
  area. The web equivalent, to have the same on the web: `html:has(dialog:modal) { overflow: hidden }`. Non-modal
  `dialog.show()` and popovers do not lock, as in browsers. Base UI's Dialog / AlertDialog / Sheet already look the
  same (their default `modal` presentation).
* **Scrolling**: the page bounces (iOS) or stretches (Android) only when its content scrolls, also under
  pull-to-refresh and while the keyboard is up, as native apps do (Safari and Chrome bounce every page);
  `overscroll-behavior-y: none` on `<html>`, else `<body>`, turns it off. A pan that starts inside a fixed box covering
  the whole viewport (`fixed inset-0`: an app-drawn sheet's backdrop and panel) never scrolls the page under it, while
  scrollers inside it scroll.

## Custom native code: modules and overrides

When the web has no API for something, the app can bring its own Swift and Kotlin (`native/{ios,android}/*.{swift,kt}`
for modules, `app/components/*.{ios.swift,android.kt}` for overrides). `next-native doctor` and `check` list what the
builds discover, per platform.

**A native module** is called from client components with the same JS on both platforms:

1. Swift: a class conforming to `NNModule` in any file under `<app>/native/ios/` (sub-folders too; several modules may
   share a file, each with its own `moduleName`, else the class name minus `Module`). No import is needed: the file is
   compiled into the app with the runtime.

   ```swift
   final class DemoModule: NSObject, NNModule {
       static let moduleName = "Demo"
       init(context: NNModuleContext) {}                       // context.presentingViewController presents UI
       func callSync(_ method: String, args: [Any]) throws -> Any? {
           guard method == "add" else { throw NNModuleError(code: "E_NO_SYNC", message: "Demo.\(method) has no synchronous variant") }
           return args.compactMap { ($0 as? NSNumber)?.doubleValue }.reduce(0, +)
       }
       func call(_ method: String, args: [Any], promise: NNPromise) throws { // main thread; settle once, from any thread
           switch method {
           case "echo": promise.resolve(["value": args.first ?? NSNull()])
           default: promise.reject("E_NO_METHOD", "Demo.\(method) does not exist")
           }
       }
   }
   ```

2. Kotlin: a class implementing `NNModule` under `<app>/native/android/`, named by its companion's `moduleName` (else
   the class name minus `Module`), constructed with an `NNModuleContext` (`context`, `activity`, `startForResult(intent)
   { resultCode, data -> }` for an activity result):

   ```kotlin
   package app.demo

   import dev.nextnative.modules.*

   class DemoModule(private val context: NNModuleContext) : NNModule {
       companion object { const val moduleName = "Demo" }
       override fun callSync(method: String, args: List<Any?>): Any? = when (method) {
           "add" -> args.sumOf { (it as? Number)?.toDouble() ?: 0.0 }
           else -> throw NNModuleError("E_NO_SYNC", "Demo.$method has no synchronous variant")
       }
       override fun call(method: String, args: List<Any?>, promise: NNPromise) = when (method) { // main thread
           "echo" -> promise.resolve(mapOf("value" to args.firstOrNull()))
           else -> promise.reject("E_NO_METHOD", "Demo.$method does not exist")
       }
   }
   ```

3. JS, in a client component, guarded so the web (and an older binary without the module) keeps a fallback:

   ```tsx
   import { callNative, callNativeSync, hasNative } from "@next-native/core/platform";

   if (hasNative("demo")) {                                   // the module name, any case
     const sum = callNativeSync<number>("Demo", "add", 2, 3.5);  // 5.5, or throws
     const r = await callNative<{ value: unknown }>("Demo", "echo", { a: 1 });
   } else {
     // the web version
   }
   ```

   Arguments and results are JSON values (object keys of a result arrive in the same order on both platforms: sorted by
   UTF-16 code unit, so `"B"` before `"a"` and `"a10"` before `"a2"`; integer-like keys come first, as in any JS object). A rejection or a
   thrown error is an `Error` whose `code` is the module's and whose message is `"<module>.<method>: <message>"`:
   `E_NO_MODULE` when the binary has no such module (a release build compiles in only the `@next-native/core` modules its
   client code calls: a deployment that starts to use another one needs a new binary, `hasNative()` tells), `E_NO_SYNC` for a method without a synchronous form,
   `E_NO_NATIVE` on the web. `call` runs on the main thread (present UI from it); `callSync` runs on the JS thread and
   must be quick and thread-safe (call it from a component or an effect, not while a module is evaluated: iOS throws
   `E_THREAD` there). One rule on both platforms for what goes wrong in a module: an `NNModuleError` thrown from `call`
   or `callSync` rejects with its code and message; any other error (a Swift `call` may throw: `throws` is optional, a
   module without it still compiles) rejects as `E_MODULE` with its text (a Kotlin exception's message; a Swift
   `LocalizedError`'s description, Foundation's errors' `localizedDescription`, else the error as printed); a result
   that is not JSON (a `Date`, NaN, a map with non-string keys) rejects as `E_RESULT` ("Demo.x resolved a value that is
   not JSON"; "returned" for `callSync`) instead of arriving as a string.

**An override** replaces a client component with a native view on one platform, wherever the server renders it (and
when it is passed as a prop to a client component); the web, and the other platform without an override, keep the
component:

* iOS: `<name>.ios.swift` beside `<name>.tsx` (or `.jsx/.ts/.js`), a SwiftUI view (`struct Badge: NNSwiftUIComponent
  { init(props: NNProps) … }`) or a UIView (`NNUIKitComponent`: `init(props:)`, `update(props:)`).
* Android: `<name>.android.kt` beside it, a framework View implementing `NNViewComponent` with a `(Context, NNProps)`
  constructor (`class Badge(context: Context, props: NNProps) : TextView(context), NNViewComponent`); `update(props)`
  gets new props when the same screen re-renders (a refresh, a Server Action), the view stays.

On both platforms a re-render of the screen (a refresh, a Server Action's tree, a dev edit, one that adds or removes
other components) keeps the views of the same component, in order, and hands them the new props: an override's own
state (a player's position, a map's camera, a tap count) survives it, also inside a client component (as its children or
passed as a prop); leaving the page drops them. The demo's `/native-code/rerender` checks this with a stateful counter
(`components/native-counter.*`; `?case=hole|children|frame` puts it in a client component).

The view fills the element's box, a block in the component's place: a CSS width or height from the parent (a flex
row's alignment, a block's full width) wins, the auto sides come from the view's own measurement (`sizeThatFits` /
SwiftUI's ideal size; `View.measure` with the offered width on Android, which takes the size one frame after the view
appears). When the view's content changes by itself later, the box follows: SwiftUI's ideal size on iOS, a
`requestLayout()` of the view on Android (a TextView's `text =` does it); a UIView override is measured again only when
the screen re-renders (use a SwiftUI override for content that resizes by itself). The component's children are not shown and no JS runs for it; props are the server's (`props.string("label")`,
`props.json("items")`); event handlers cannot cross (a Server Action can, as data). A `.ios.swift` / `.android.kt` file
without such a type, or without a component beside it, is compiled in but replaces nothing (`doctor` warns).

### The tab bar from native code

Use `look` and `minimize` on `TabBar.Root` and CSS for colors, icons and badges.
For other changes a native class gets the bar on both platforms. One per app, found by the
build like a module (two are an error; `doctor` lists it). For example, a mini bar above the tabs showing a summary line.

```swift
final class AppTabBar: NNTabBarCustomizing {                       // native/ios/AppTabBar.swift; main actor
    init() {}
    func configure(_ controller: UITabBarController, context: NNTabBarContext) {  // context: reason, tabs, selected, tint, placement
        controller.tabBar.standardAppearance.stackedLayoutAppearance.normal.titleTextAttributes = [.font: UIFont.systemFont(ofSize: 10, weight: .heavy)]
        if #available(iOS 26, *), controller.bottomAccessory == nil {
            controller.tabBarMinimizeBehavior = .onScrollDown
            controller.bottomAccessory = UITabAccessory(contentView: MiniPlayer())
        }
    }
    func didSelect(_ tab: NNTabBarContext.Tab, in controller: UITabBarController) {}   // optional
}
```

```kotlin
class AppTabBar : NNTabBarCustomizing {                            // native/android/AppTabBar.kt; main thread
    override fun configure(bar: NNTabBar, reason: NNTabBar.Reason) {
        if (reason == NNTabBar.Reason.SETUP) bar.accessory = MiniPlayer(bar.context)
    }
    override fun didSelect(tab: NNTabBar.Tab, bar: NNTabBar) {}    // optional
    // optional: a bar of your own in place of the markup (or of the rail): call bar.select(index) when an item is tapped
    override fun createBar(context: Context, bar: NNTabBar): View? = null
}
```

* **When**: `configure` runs after next-native applied the markup and CSS (`setup`), and again after it wrote to the bar
  or what the bar follows changed: `tabs` (an item's label or badge, on iOS its icon, or the list), `style` (the current tab's color, icons,
  a minimize / sidebar property), `traits` (iOS: dark mode, size classes, Dynamic Type, contrast), `placement` (a bar
  that moved: an iPad's window, a fold, Android's rail), Android also `INSETS`. It must be idempotent. `didSelect` gets
  every change of the selected tab (a touch, a link, back, a deep link), and the first one.
* **The hook wins**: next-native writes a value only when its own (the markup's or CSS's) changed, and the hook runs
  after that write. So a tint, badge, title, image or minimize behaviour the hook sets stays; a badge the markup changes
  later is written and the hook decides again. Nothing the hook leaves alone changes.
* **What stays next-native's**: the tabs, the selection, the back stacks, the controller's `delegate`, whether the bar
  shows. A hook that changes them gets them put back with a log line (iOS); open a page with `NNAppLinks.open("/route")`.
  The document's markup stays the source for tabs and labels (agents, Tab stops).
* **The accessory** shows with the bar: it leaves with it on a push to a page outside the tabs' layout and comes back (set
  it whenever you like, from a module too: while the bar is hidden it waits for it). The
  page ends above it: on iOS its room is in `env(safe-area-inset-bottom)`, on Android the page scrolls further by its
  height. A persistent sheet rests above it. While a minimized bar is small, iOS puts the accessory beside it (trait
  `tabAccessoryEnvironment == .inline`); on Android it follows the bar down. Send it data with a module in the same file.
* **iOS**: with a hook iPhones get a `UITabBarController` too (iOS 18+; without one a bare `UITabBar`, lighter at launch:
  about +28 ms, measured on the Shop), on iOS 17 the hook does not run. `bottomAccessory`, minimize and Liquid Glass need
  iOS 26 (`#available`). An agent's tap on a tab goes through the markup, as before.
* **Android** keeps your markup with `look="sidebar"`. Only `system` enables the rail
  (`bar.view`, `bar.placement`) at a viewport width of at least 600 dp and window height of at least 480 dp
  outside tabletop posture. With `system`, `createBar` replaces the bottom bar or rail with any View, including
  Material's `BottomNavigationView` if you pin its Maven artifacts (next section). Give a bottom bar
  `bar.bottomInset` of padding. The markup is hidden meanwhile,
  the page keeps its CSS room, and `minimize="on-scroll-down"` does not move your bar. Views are yours to rebuild on `SETUP`
  (a new activity, density or font size).

**Builds and dev**: `build ios|android` compile every file found into the app and generate the registration table
(`.next-native/{ios,android}/generated/NNGenerated.*`, kept by R8 in release). In `dev`, an edit to app Swift or
Kotlin rebuilds the shell and relaunches it (Android through the persistent compile JVM); a Swift or Kotlin compile
error is printed as the compiler's `file:line:col: error: …` lines with their source lines (`build` and `dev`, exit 1)
and shown on the device's dev overlay while the app keeps its last build; undoing the error clears it. On macOS
dev checks inode, modification time, change time and size to catch replacements that preserve timestamps.
Dev verifies file events with periodic scans of native inputs (including vendored framework sources),
routes, client files, env and style inputs, and polls route manifests. Other platforms default to file events.
On macOS, file events signal edits to client components through one private file that Rolldown checks
every 40 ms. Save-to-patch measurements exclude device rendering.
Use `NN_WATCH_POLLING=1` only where file events fail, such as on some network drives. It removes
immediate events and retains scan backoff up to 5 s. `NN_WATCH_POLLING=0` uses direct events
for both project and island graphs, so a dropped event can lose a save. Neither setting changes Next.js's own watcher.
Attributes on a module's declaration are fine (`@objc(Greeter) final class GreeterModule: NSObject, NNModule`,
`@MainActor …`, Kotlin `@Suppress(…) class …`); there is no AndroidX, so React Native's `@Keep` does not resolve and is
not needed (R8 keeps the registered modules).

## Packages with native code

For package authors: an npm package can bring Swift and Kotlin modules and component overrides (as the app's own
`native/` ones above), Info.plist keys, entitlements, prebuilt iOS frameworks (`.xcframework`) and resources, an
AndroidManifest fragment, Android resources, R8 rules and pinned Maven artifacts (`.jar`, `.aar` with its resources,
manifest, rules and native libraries). The build reads the `"next-native"` field only from the app and its
**direct dependencies** in `package.json`. It resolves packages through `node_modules`. This includes hoisted
packages and pnpm links. Yarn Plug'n'Play is unsupported. The build reads data without running package code.

If `doctor` shows `acme-ui → @sdk/maps`, the installed library uses a package with native code.
Check if your app needs this feature. If it does, add a compatible version of `@sdk/maps` to the app's
`dependencies` and rebuild the native app. Move it there if it is in `devDependencies`. The diagnostic follows
installed `dependencies` only. It cannot determine which features your app uses. It never adds native code.

A complete example is the repository's test package,
`packages/next-native/test/fixtures/native-pkg`.

```jsonc
// node_modules/acme-native/package.json
{
  "name": "acme-native",
  "next-native": {
    "abi": 1,                                              // optional; a newer one stops an older next-native with a clear error
    "ios": {
      "sources": "native/ios",                             // Swift files (sub-folders too), compiled with the app
      "infoPlist": { "AcmeGreeting": "Hello" },            // keys added to the app's Info.plist (any plist value as JSON)
      "entitlements": { "aps-environment": "development" }, // the app's entitlements (CODE_SIGN_ENTITLEMENTS; simulator builds link them in, as Xcode)
      "frameworks": [                                      // prebuilt .xcframeworks: a zip (url or "file") or an .xcframework folder ("file")
        { "url": "https://github.com/onevcat/Kingfisher/releases/download/8.15.0/Kingfisher-iOS-8.15.0.xcframework.zip",
          "sha256": "5ebcb81aea3b48ea463018c87bf78981c7e820d2645f33344264832192b32a3c" }
      ],
      "resources": ["native/ios/Acme.bundle", "native/ios/Acme.xcassets"] // copied into the app (catalogs compiled)
    },
    "android": {
      "sources": "native/android",                         // Kotlin files (sub-folders too), compiled with the app
      "manifest": "native/android/AndroidManifest.xml",    // a <manifest> fragment, below
      "resources": "native/android/res",                   // an Android res folder (values/, drawable/, xml/, …)
      "proguard": "native/android/rules.pro",              // R8 rules (release builds)
      "maven": [                                           // pinned jars / aars (below); or "file": "libs/x.jar"; or a JSON file with the list
        { "url": "https://repo1.maven.org/maven2/javax/inject/javax.inject/1/javax.inject-1.jar",
          "sha256": "91c77044a50c481636c32d916fd89c9118a72195390452c81065080f957de7ff" }
      ]
    }
  }
}
```

* **Modules** are found and called exactly as the app's own (`NNModule` types / classes, `callNative` / `hasNative`
  from `@next-native/core/platform`); the package's JS can wrap them (and keep its web fallback). A module name used twice
  (two packages, a package and the app, any case) stops the build naming both.
* **The manifest fragment** is a `<manifest>` with `<uses-permission>`, `<uses-feature>`, `<permission>`, `<queries>`
  (beside the shell's) and an `<application>` whose children (`<meta-data>`, `<service>`, `<receiver>`, `<provider>`,
  `<activity>`) join the shell's; `${applicationId}` is replaced. No attributes on `<application>`. Permissions the shell
  declares already are dropped; the same element from two packages is added once.
* **Maven artifacts**: each one downloaded once into the shared cache and checked against its SHA-256, and linked once
  however many packages (or the Lottie splash) pin it; one file name pinned at two SHA-256 values (two builds of one
  library) is an error naming both packages: agree on one. An **`.aar`** joins whole, as Gradle would add it: its
  `classes.jar` and `libs/*.jar`; its `res/` (an R class is generated for the library's own package, so its code finds
  its strings, layouts and styleables); its `AndroidManifest.xml` (permissions, features, queries and the `<application>`
  children: services, receivers, providers, activities, meta-data; `${applicationId}` filled, `.Relative` class names
  made full, `tools:` attributes dropped; merged by the fragment rules, so a conflict names both packages; a
  `minSdkVersion` above the app's is an error); its `proguard.txt`; its `jni/<abi>/*.so` for the app's ABIs (a missing
  ABI is an error naming it); its `assets/`. There is no Gradle and **no dependency resolution**: list every artifact
  the code needs (a library's own dependencies from its POM, e.g. zxing-android-embedded needs zxing `core`); no AndroidX
  unless you ship it. R8 names a class that is still missing ("Missing class androidx.core.app.ActivityCompat
  (referenced from …)"): list its artifact, or add `-dontwarn` for a path your code never takes. A library built with a
  newer Kotlin than next-native's still links (the app's Kotlin skips the metadata version check when packages bring jars).
* **iOS frameworks** (`.xcframework`, zipped or a folder; a folder is pinned by its tree's SHA-256, which a mismatch
  prints): the slice for the build is picked (simulator or device, arm64; none is an error naming the package and the
  slices it has). A **dynamic** framework is linked, copied into the app's `Frameworks/` and signed with it (its own
  `PrivacyInfo.xcprivacy` and resources stay inside it, where `Bundle(for:)` finds them); a **static** one is linked into
  the executable, its `PrivacyInfo.xcprivacy` kept as `<Name>_Privacy.bundle` (other resources inside a static
  framework are not copied: ship them in `resources`). Every framework the app loads must be listed: a build that would
  stop at launch ("Library not loaded: @rpath/X.framework/X", a framework's own dynamic dependency) fails naming it.
  No CocoaPods, no Swift Package Manager source builds, no dependency resolution. A framework named `Lottie` cannot join
  an app that links next-native's own Lottie (a Lottie splash, or a dependency on a Lottie engine): the build stops
  naming it.
* **iOS resources**: files, folders and `.bundle`s are copied into the app by name (`Bundle.main.url(forResource:…)`);
  `.xcassets` catalogs are compiled together with the splash's into the app's one `Assets.car` (`UIImage(named:)`,
  `UIColor(named:)`). A name another package or next-native uses (`Info.plist`, `nn`, `Frameworks`, `NNSplashImage`,
  `AppIcon`…) is an error naming both: prefix your names.
* **Component overrides**: a package's client component with `<name>.ios.swift` / `<name>.android.kt` beside it (as an
  app's, above) is replaced the same way wherever the app renders it.
* **The app itself** can use the same field in its own package.json (no `sources`: its `native/` folders are found
  already), e.g. to add an `.xcframework`, an `.aar` or resources for its own modules.
* **Conflicts are errors** naming the package: an Info.plist key or entitlement that another package sets differently or
  that next-native sets itself (`CFBundleIdentifier`, the usage texts of `permissions`…), a manifest element of the
  same kind and `android:name` declared differently, a missing file, an unknown field.
* Installing, updating or removing such a package rebuilds the shell (its files are part of the native hash).
  `next-native doctor` and `check` list what each package brings per platform.

**App lifecycle hooks**: a module's type can receive the app's lifecycle (its instances are made on first use from JS,
too late for a launch). iOS: the module also conforms to `NNAppHooks`, whose methods are static (all optional):
`didFinishLaunching(options:)`, `open(_ url:) -> Bool` (true: handled, the router ignores the URL; a cold launch's
URL too), `didRegisterForRemoteNotifications(deviceToken:)` / `didFailToRegisterForRemoteNotifications(error:)`
(forwarded as is; the app delegate implements them only when some module conforms to `NNAppHooks`), `willEnterForeground()` (also at launch), `didEnterBackground()`. Android: the module's
`companion object` implements `NNAppHooks`: `onLaunch(activity, intent)` (or `onLaunch(activity, intent, restored)`:
`restored` is true when the system made the activity again from its saved state after it ended the process, and
`intent` is then the task's first one again: do not handle it twice), `onNewIntent(activity, intent): Boolean`
(true: handled, the navigator ignores it; also asked for a launch intent with a URL, so a cold launch's URL too), `onForeground(activity)` (also at launch), `onBackground(activity)`. Runtime permissions:
`context.requestPermissions(arrayOf("android.permission.POST_NOTIFICATIONS")) { granted -> }` (declare the permission in
the package's manifest fragment). Main thread throughout.

```swift
final class AcmeModule: NSObject, NNModule, NNAppHooks {
    static let moduleName = "Acme"
    init(context: NNModuleContext) {}
    static func willEnterForeground() { NNModuleEvents.emit("acme:foreground", detail: ["at": Date().timeIntervalSince1970]) }
    func call(_ method: String, args: [Any], promise: NNPromise) { promise.resolve(nil) }
}
```
```kotlin
class AcmeModule(private val context: NNModuleContext) : NNModule {
    companion object : NNAppHooks {
        const val moduleName = "Acme"
        override fun onForeground(activity: Activity) = NNModuleEvents.emit("acme:foreground", mapOf("at" to System.currentTimeMillis() / 1000.0))
    }
    override fun call(method: String, args: List<Any?>, promise: NNPromise) = promise.resolve(null)
}
```

**Events to the page**: `NNModuleEvents.emit(type, detail)` (both platforms, any thread) fires a `CustomEvent` of that
type on the page's `window`, `detail` a JSON value: the package's JS listens with `window.addEventListener("acme:foreground",
(e) => e.detail)`. Prefix the type with the package's name. An event sent before the page's JS runs (at launch) is
dropped: keep such state in the module and let JS read it with `callNative`. Web islands do not get these events.

**Opening a route from a module**: `NNAppLinks.open(href)` (both platforms, main thread) opens a route path
(`"/orders/42?tab=items"`) or a URL of the app's scheme (`nn-<bundle id>://orders/42`) as a deep link does: in the tab
it belongs to, a new history entry. Called before the first screen exists (from `didFinishLaunching` / `onLaunch`, or
`onNewIntent` for the launch intent: what a notification's tap that started the app looks like), the route is the first
screen, as a cold launch's deep link. Any other URL returns `false` (open it yourself). It is how a push package turns a
tap into a page.

## Native extension targets

Home-screen widgets, a share extension / share target, rich notifications: what runs outside the app's screen is native
code in every framework (React Native and Expo add them as native targets too, e.g. `@bacons/apple-targets`), and so it
is here: Swift and Kotlin, no React. One folder per target, a `target.json` beside its code; next-native builds, embeds,
signs and lists them (`doctor`, `check`).

```text
native/ios/targets/widget/target.json         {"kind": "widget"}
native/ios/targets/widget/DemoWidget.swift    a WidgetKit @main WidgetBundle (any number of Swift files)
native/ios/targets/share/target.json          {"kind": "share", "route": "/extension-targets/shared"}
native/android/targets/widget/target.json     {"kind": "widget", "label": "Counter"}
native/android/targets/widget/DemoWidget.kt   an AppWidgetProvider
native/android/targets/widget/res/            layout/, xml/<info>.xml (<appwidget-provider>), drawable/, values/
native/android/targets/share/target.json      {"kind": "share", "route": "/extension-targets/shared"}
```

**iOS**: each folder is an app extension (`<Name>Extension.appex` in the app's `PlugIns/`, bundle id
`<bundleId>.<folder name>`), compiled from the folder's Swift files (sub-folders too; they are not part of the app).
See [extension settings](../packages/next-native/skill/next-native/references/device-and-native-code.md#extension-settings)
for the fields in `target.json`.

Simulator builds compile each target with swiftc (cached) and ad-hoc sign it; device and App Store builds add it as a
target of the generated Xcode project, signed with the app's team (automatic signing registers the extension's id and
the App Group with the team on the first device build: `-allowProvisioningUpdates`). The app and every target share the
App Group (its entitlement and `NNAppGroup` in each Info.plist).

**Android** has no extensions: a target is part of the app. `widget`: an `AppWidgetProvider` subclass in the folder
(found, or `"provider": "app.demo.Widget"`) and its `res/xml/<info>.xml` (`<appwidget-provider>`: size, `initialLayout`,
`updatePeriodMillis`; found, or `"info"`) become a `<receiver>`; the folder's `res/` joins the app's resources and its
Kotlin is compiled with the app's (no R class: `context.resources.getIdentifier("demo_widget", "layout",
context.packageName)`). `share`: an `<activity-alias>` of the app's activity with an `ACTION_SEND` filter for
`"mimeTypes"` (default `["text/plain"]`) opens `"route"` with `?url=&text=&title=`, as iOS's built-in share extension.
`label`: the name in the widget picker / share sheet (default: the app's). After **Force stop** in Settings, Android cancels the app's
PendingIntents: a widget's tap does nothing until its next update (`reloadWidgets()` or `updatePeriodMillis`).

**Sharing data**: `@next-native/core/shared-data` (a client component; built into an app with targets on that platform):

```tsx
import { get, reloadWidgets, set } from "@next-native/core/shared-data";

await set("widget", { count: 3, label: "Today" });   // any JSON value, stored as its JSON text (null removes it)
await reloadWidgets();                                 // iOS: WidgetKit's timelines (a kind: one widget); Android: the providers' onUpdate
const last = await get<{ url?: string; text?: string }>("share");  // what the last share brought
```

iOS: the App Group's `UserDefaults`; a target reads it with `NNSharedData` (compiled into every target):
`NNSharedData.decode(Value.self, "widget")`, `.string(key)`, `.number(key)`, `.value(key)`, `.set(key, value)`, and
`NNSharedData.appURL("/route")` (the app's deep link, e.g. a widget's `.widgetURL`). Android: the app's
`SharedPreferences`; a provider reads it with `dev.nextnative.modules.shareddata.NNSharedData.value(context, key)`
(`string`, `number`, `set`, `reloadWidgets`). On the web the values live in `localStorage` and `reloadWidgets` does
nothing, so the same page runs everywhere.

The built-in share extension keeps what it got under `"share"` and says "Sent to <its name>". iOS has no public API
for an extension to open its app (only widgets can), so the app opens the route itself (with `?url=&text=&title=`)
the next time it starts or comes to the front, within an hour of the share; Android's share target opens it at once. Live Activities, App Clips and watchOS / Wear OS apps are not built. Signed builds carry the targets (including a widget and share extension, and signed Mac builds with automatic signing). Not yet: the extensions checked working on a device (a widget's content on the
Home Screen, the share sheet handing off to the app), a JS API for App Group files (one `appGroup` per
app), dev reload of a target's code (a shell rebuild; a widget needs `reloadWidgets()`), a built-in principal class
for `notification-service`.

## Accessibility

[Dialog focus return](../packages/next-native/skill/next-native/references/app-shell.md#accessibility)
depends on the activated trigger remaining available. Check VoiceOver or TalkBack separately from DOM focus.

Both platforms derive accessibility information from the HTML and ARIA in your markup.

* **VoiceOver and TalkBack** read the page's roles, names and states from its HTML and ARIA, in document order, as
  Chrome's tree has them.
* **Hardware keyboards** (iPads; Android; iPhones from the first field you tap): Tab and Shift-Tab move focus in
  Chrome's order (`tabindex` > 0 first, `tabindex="-1"` only from code, a radio group is one stop, a modal dialog
  keeps Tab inside), through web islands (Tab enters the island's page at its place and leaves after its last control; an island whose content is all
  portals, a cookie banner, is a stop while they draw)
  and, on iOS, the system tab bar's items at your tab bar's place; after a tap, Tab goes on from the tapped place, as
  in Chrome. Enter activates links and buttons; Space activates buttons, checkboxes and radios. `:focus-visible`
  and `:focus-within` come from the keyboard, never from a tap (a tap does not focus a button, as Safari). Style focus
  with Tailwind's `focus-visible:`; the browser's default ring shows where you do not (`outline-none` removes it).
* **`element.focus()`**, `autofocus` and `document.activeElement` work on focusable elements. A text field's `focus()` and React's `autoFocus` raise the keyboard, as in React Native (Mobile Safari on a
  phone shows none for `autoFocus`); on a pushed screen or a sheet it rises with the transition. For an `autoFocus` meant
  for the desktop only (a search box on a home page): `autoFocus={!isNative}` (`@next-native/core/platform`). A modal `<dialog>` and Base UI's Dialog, AlertDialog and Drawer move focus into themselves when they
  open and back to the trigger when they close. While one is open, the page behind it is hidden from VoiceOver and
  TalkBack and Tab stays in it. Shown as a native sheet (a Drawer at any snap point) or as the card of a modal route's
  sheet, UIKit's presentation keeps VoiceOver in it, and the page also leaves the tree UI tests read (XCUITest), as in
  Safari. A modal route presented as a native sheet is itself modal for VoiceOver and TalkBack (the sheet covers the
  page), also without a dialog; on Android TalkBack hears its title (its dialog's name, else its first heading), its
  focus goes in, and back to the link that opened it when the sheet goes (`docs/LIMITS.md`, Accessibility).
* **Form controls**: a checkbox or radio inside its `<label>` has the label's frame for VoiceOver's cursor and UI tests,
  as in Safari (touch exploration finds it on its box only); a validation message (`required`, `pattern`…) shows above
  the field, clear of the keyboard, and is announced. Base UI's Checkbox, Switch and Radio are named by their
  `<label>` (read once), tab panels by their tab, a menu by its trigger, a group by its GroupLabel, and menu checkbox /
  radio items carry their checked state, as in Chrome. A persistent sheet (Drawer
  `modal={false}`) appears between the page and the tab bar in the accessibility tree on both platforms. Not yet: an inline `<label>`'s text next to the control it names is
  read again.
* **Live regions**: `aria-live`, `role="status"`, `role="alert"`, `role="log"` and `<output>` announce what was added to
  them. sonner and Base UI toasts announce themselves, and their cards (an action, a close button) are reachable
  with VoiceOver and TalkBack, as in the browsers.
* **Platform touches**: on iOS, Settings › Accessibility › Button Shapes underlines links and gives borderless buttons
  a shape, as UIKit does. iPads show the pointer's hover effect on links and buttons. On Android, add the opt-in
  `native-ripple` class (Tailwind, `@next-native/core/tailwind.css`) to give a button Android's ripple. It uses the text
  color, or `[--native-ripple:#2563eb]`; on `<body>` it applies to every button. Browsers do not ripple, so it is off
  by default.
* **Keys a focused element takes** (besides Tab, Enter, Space, Escape): the arrows, Home, End, PageUp and PageDown reach
  it as `keydown`, so roving-focus widgets (Radix / Base UI tabs, menus, radio groups, toggle groups, sliders) work from
  a keyboard; a native radio group's arrows move its check and a native `<input type="range">` steps, as in Chrome. A
  key the page does not use (no `preventDefault()`) scrolls the scroll container around the focused element, as Chrome:
  40 px per arrow, a screen less 40 px per page key or Space on a link, Home / End to the ends. A scroll container
  with nothing keyboard-focusable inside (a carousel of images, a chat list; a `tabindex="-1"` element does not count,
  and of nested ones only the inner one) is a Tab stop of its own, as in Chrome, so the keys can scroll it.
* **Sliders.** A labelled `<input type="range">` exposes a Slider on iOS and a SeekBar on Android.
  The adjust action steps the value. For `role="slider"`, handle the arrow keys
  [for your orientation](../packages/next-native/skill/next-native/references/app-shell.md#accessibility).
  A custom slider can be adjustable even when iOS automation reports its type as Other.
* **Cards holding controls** (a `<button>` / `role="button"` / link card with buttons inside): the inner controls are
  VoiceOver / TalkBack elements of their own, as in Chrome's tree; a card named with `aria-label` (or holding only
  controls) is one element of its own, read first.
* **Toggle buttons.** With `aria-pressed`, iOS exposes a button selected when pressed.
  Android exposes a checkable ToggleButton. Test the spoken state on each platform.
* **Validation.** `aria-invalid` marks a field invalid on Android. UIKit lacks an equivalent
  state, so tie the error message to the field with `aria-describedby`.
* **Text size**: neither platform scales `px`/`rem` text with the system font size, as Safari and Chrome do not. Opt in
  as for the browsers: on iOS `font: -apple-system-body` (and `-apple-system-headline`, `-footnote`, `-title1`…) in your
  CSS is that text style at the user's Dynamic Type size, as in Safari (Chrome and Android ignore it; the guard
  `@supports (font: -apple-system-body)`, with or without `and (-webkit-touch-callout: none)`, is true on iOS only); on Android
  `<meta name="text-scale" content="scale">` (in the root layout, or `metadata.other`) scales the default font size and
  rem by the system font size, as Chrome (`docs/LIMITS.md`, Accessibility).
* **Tables, tabs, lists**: `<table>` cells are announced with their row, column and headers (`<th>`, `scope`), a
  `role="tablist"`'s tabs as "tab, 2 of 3", list items with their place (Android; `aria-posinset` /
  `aria-setsize` are not read, as in Chrome on Android: a list you window yourself says the rendered rows, a
  next-native virtual list all of them); a layout table should say `role="presentation"`.

**What you do yourself, as on the web** (the runtime cannot invent what the markup does not say; the same rules make
your web version accessible):

* Name every control that has no visible text: icon buttons and icon links need `aria-label` (or visually hidden
  text), images that carry meaning need `alt`, decorative ones `alt=""`; an inline `<svg>` without `aria-label` or
  `<title>` is not read, as in Chrome.
* Label every field: `<label htmlFor>` or a wrapping `<label>`, else `aria-label`. A placeholder is only a fallback
  name. Tie hints and errors with `aria-describedby`; set `aria-invalid` on the field that failed.
* Use real elements: `<button>` and `<a href>` rather than a `<div onClick>` (a div is neither focusable nor read as
  a button unless you add `role`, `tabIndex={0}` and key handling, as on the web). Headings (`<h1>`–`<h6>`) and
  landmarks (`<main>`, `<nav>`, `<header>`, `<footer>`) are how a reader skims a screen.
* State belongs in ARIA when the element does not carry it: `aria-expanded` on a disclosure button, `aria-pressed` on a
  toggle, `aria-selected` / `aria-current` on the active tab or link.
* Announce what changes out of sight with a live region (`role="status"` for results, `role="alert"` for errors);
  a streamed chat reply should be one `aria-live="polite"` region, not one per token.
* Keep hit targets at least 44 × 44 pt (iOS) / 48 × 48 dp (Android): the runtime keeps your CSS sizes, as the browser
  does, so a 24 px icon button stays 24 px.
* Check contrast in both color schemes; your page's colors are yours (the runtime's own chrome follows the system).
* Try it: VoiceOver (iOS Settings › Accessibility, or the triple-click shortcut), TalkBack, a hardware keyboard on an
  iPad or the Android emulator, and the largest text size; compare with your web version in Safari and Chrome.

## Updates by deployment (OTA)

A Server Component can be prerendered or rendered on request. With `@next-native/core/next`,
`next build` publishes native deployment files alongside the website. Installed apps adopt
compatible updates as a unit so the page and client code agree.
Set `serverUrl` and [sign deployments](guides/ota-signing.md) for release updates.

```ts
// next.config.ts
import { withNextNative } from "@next-native/core/next";
export default withNextNative({ /* your config */ }); // adds the core package to transpilePackages
```

* **Signed** (docs/guides/ota-signing.md): the host signs deployments with `NN_OTA_SIGNING_KEY`. Release apps
  verify the signature against `updates.publicKeys`. `doctor` ("Updates over the air") verifies the https `serverUrl`'s current
  deployment; release `build ios|android` stops on an unsigned one (`--allow-unsigned-server`).
* **Timing.** By default, the first launch waits up to 1.5 seconds for an update. Later cold launches
  can switch within two seconds of the first frame if the user hasn't interacted. The same window applies
  after 30 minutes in the background unless the screen holds input or a presentation is open. If the old
  deployment disappears, navigation can switch immediately or ask before discarding input.
  See [update timing](guides/updates.md).
* **Update UI and policy.** See [Updates](../packages/next-native/skill/next-native/references/updates.md)
  for first launch, resuming, required deployments, store gates, deferral and custom prompts.
  On the web the state stays `none`. Calling `apply()` or `applyUpdate()` reloads the document.
* **Offline.** The app can use its embedded content or the last deployment it adopted.
  For an unembedded first page, see [offline launch rules](../packages/next-native/skill/next-native/references/releases.md#offline-launch).
  Private responses need the server.
* **Rollback.** Both platforms reject an older signed deployment, including the embedded one.
  See [how to sign a rollback](guides/ota-signing.md#rolling-back).
* **Crashes**: if the app dies in a launch's first render or within 2 s of showing a deployment it downloaded (or of
  switching to one), the next launch goes back to the previous one and adopts the new one again; after a second such
  crash in a row it waits until you deploy something else. A download that is cut short or damaged, or a file damaged
  on the device later, is never used: the app keeps running what it has and fetches it again.
* **Pages from the app bundle**: after an update, a page the app bundle prerendered shows at once only if nothing it
  runs on the client changed in the new deployment (its and its layouts' client components, the code they share, the
  styles); otherwise it shows its loading state until the server's page arrives. A deployment that changes any class
  does this for every bundled page; one that changes only server components keeps them all.
* **Static exports** (next.config `output: "export"`, `serverUrl` = any static host): `next build` writes these files
  into `out/` too; upload all of it. The check asks the launch route's `.txt` (its build id; with a `deploymentId`, which
  Next writes into no page and a static host sends no header for, the `?dpl=<id>` of its `/_next/static` URLs; ~4 KB), a deployment's
  first frame is that `.txt` page, and no link prefetch goes to the host (it serves files only). With `"bake": "all"`
  an update brings every page, so the app keeps working offline (`docs/guides/client-only.md`).
* **Hosts**: on Vercel, turn on Skew Protection (it sets `deploymentId`): the app is pinned to the deployment it runs
  (`x-deployment-id`), as browser tabs are, and Server Actions keep working across deploys. Elsewhere set `deploymentId`
  and route by it. Without pinning the app still updates by build ID.
  What other hosts need (a proxy passing the host on and not buffering streams, a CDN keyed on the query and purged
  per deploy, rolling deploys, Cloudflare through OpenNext): `docs/guides/hosting.md`.
  `next-native publish` does the same after a plain `next build`. Without pinning, or once a pin is past the host's
  max age, the server may answer from another deployment: the app never shows such a page with its own client code and
  styles. A foreground navigation can switch when safe. Save drafts and catch
  `unstable_isUnrecognizedActionError` from `next/navigation` when an action is no longer available.
* **Older binaries** can adopt compatible deployments. Use `hasNative` from `@next-native/core/platform`
  for features an installed binary might lack. See [store gates and rollout settings](../packages/next-native/skill/next-native/references/updates.md#configure-next-nativeconfigjson).

## Frame rate and JavaScript delay

Tap **FPS + JS** on the floating dev button. The [meter reference](../packages/next-native/skill/next-native/references/debugging.md#performance-meters)
explains UI FPS, JS ms, RAM MiB, Views, Rows and the fields in `next-native inspect --json`.
Compare memory on the same platform. Check time to visible content in release.

Dev warns once when three consecutive commits each render more than 30 components without sending a native batch.
The warning names the most frequent component in the last commit. Check whether a parent subscribes to changes only
one child needs, or whether fresh props defeat memoization. When React Compiler is enabled, the dev terminal lists
the locations and reasons it skipped. A skipped function alone does not establish a performance problem.

## Inspector

"Inspect element" for the native app, in dev builds (`next-native dev ios`, `dev android`).
iOS and Android have all four ways below.

* **In the app:** a three-finger long-press (two fingers on the iOS simulator and the Android emulator) turns inspect mode
  on; tap any element (taps go to the inspector, drags still scroll the page). It
  gets Chrome's box-model highlight, and a panel lists where it comes from (the JSX's `file:line:column`, then each
  owner component, from client components up to the server component that rendered the page), the CSS rules that
  match it in cascade order (with `@media`/condition and the CSS file and line; overridden declarations struck
  through; rules that do not apply now, dimmed, with the reason, e.g. `dark: light mode`), the box model, native
  decisions (Liquid Glass and why, presentation, virtualized row, client component; on a layout's element, whether a
  whole-screen push fits the pushes under it: `push`, iOS) and computed values. Every location opens in
  your editor; ↑ selects the parent. The copy icon copies a prompt for your AI agent (below). Drag the panel by its header to see what is under it. Inspect and Highlight are
  exclusive (turning one on turns the other off). `next-native inspect --ui` turns inspect mode on from the terminal.
* **Highlight:** the dev button's menu → *Highlight* outlines every element on screen by how it is rendered: blue
  server markup, green a client component (labelled with its module), purple a Base UI / Radix shim (the component),
  red a web island (a WebView), dashed orange a virtualized list row, cyan a system presentation (sheet, popover or
  callout) and pink a CSS-drawn overlay; a legend counts each. Tap an outline for what it is: the web
  island's reason (as the CLI prints it), the client component's module, the shim, the overlay's presentation and why, the native
  view class. Pans still scroll. `next-native inspect --highlight on|off [--at x,y]` does the same from the terminal
  (counts, labels, and the card for the element at x,y). Dev builds only.
* **Chrome DevTools:** open `chrome://inspect`, *Configure…*, add `localhost:3101` (the companion port), and click
  *inspect* under the app. The Elements panel shows the app's native element tree, live; hovering a node highlights it
  on the device, Styles and Computed show the rules and values, the element picker picks on the device or in the
  screencast of the app, and the app's console output is in Console. (Or open
  `devtools://devtools/bundled/inspector.html?ws=127.0.0.1:3101/devtools/page/<device id>`, ids from `/json/list`.)
* **Terminal and agents:** `next-native inspect <id>` (ids from `next-native inspect`), `--at x,y`, or `--pick` to wait
  for a tap in the app; `--open` opens the JSX, `--json` prints the record. MCP: `inspect` and `open_source`.

**Copy for AI:** select an element and tap the copy icon in the panel's header. A prompt is then on your computer's
clipboard: the element, its classes, its JSX `file:line:column`, the components around it, the route, the platform and
the path of a picture of it (in `.next-native/inspect/`, the newest 20 are kept). Paste it into Claude Code, Codex or
Cursor and write what to change on its last line. The page's text is not in it. On Linux it needs `wl-copy`, `xclip` or
`xsel`.

"Open in editor" uses, first found: `"inspector": {"editor": …}` in next-native.config.json, `NN_EDITOR`,
`REACT_EDITOR`, `VISUAL`, `EDITOR` (a CLI such as `cursor`, `code`, `zed` or `webstorm`, a command template such as
`"my-editor --goto {file}:{line}:{column}"`, or a URL template such as `"vscode://file/{file}:{line}:{column}"`), then a
running Cursor/VS Code/Windsurf/Zed/JetBrains/Sublime, `cursor` or `code` on the PATH, and finally the `vscode://` URL.

Server component locations come from next dev's own debug info (on both platforms);
client component locations from the JSX transform (exact, also with the React Compiler). Elements whose payload came from a release bundle have no server
source until the route is fetched from `next dev` again.

## Agents

A running `dev` session can be driven by agents through its companion server (default
`http://localhost:3101`). The session is described in `.next-native/dev.json`.

* **CLI:** `inspect [<id> | --at x,y | --pick]`, `tap <id> | --text <t> | --testid <t> | --at x,y`, `type <id> <text>`,
  `dialog [accept|dismiss] [--text <t>]` (a `prompt()`'s text; for a `@next-native/core/alert`, the index of the button to
  press), `scroll <dy>`, `navigate <path>`, `reload`, `screenshot [--out f.png] [--status-bar]`, `logs [--since <seq>]`.
  Add `--json` for machine-readable output. `tap --text` matches what an element shows (exact first; an
  `<input type=submit>` by its value) and reaches into web islands: the WebView page's element by text or test id, then a
  touch at its centre (Android: a real touch for the WebView; iOS: the pointer, touch, mouse and click events Mobile
  Safari fires, in the page), as `--at x,y` over a web island does. `screenshot` composites every window the app shows
  (the page, toasts, alert() / confirm() dialogs and pickers, sheets); while the system keyboard is up (another
  process draws it) it takes the platform's capture instead (`simctl io screenshot`, `adb screencap`), scaled to the
  same size (an iPhone has no capture from the Mac: its image is the app's own windows). The status bar and the home
  indicator are drawn by the system, so the app's image has none: `screenshot --status-bar` takes the simulator's /
  Android device's own capture (at the app image's size with `--scale`; the MCP tool's `statusBar`).
* **Arguments:** a negative number is a value (`scroll -300` scrolls up, `tap --at -4,20`, `type @3 -1`); `type <id>
  hello world` types the words joined by a space (quote to keep runs of spaces); any other stray word stops with the
  fix (`tap --text Sign in`: quote it, `--text "Sign in"`). Quote a path with `?` or `&` (`navigate '/search?q=a&p=2'`):
  zsh globs `?` (no matches found) and `&` ends the command in every shell.
* **Comparing with Chrome from a script:** tap with real input (CDP `Input.dispatchTouchEvent` / `dispatchMouseEvent`,
  Playwright's `tap()` / `click()`), not `element.click()` (only `click` fires: Radix tabs and menus stay closed).
  `scripts/chrome-steps.mjs` in this repository does so (`["click", text]`, `["tapSel", css]`, `["tapAt", x, y]`).
* **MCP:** `next-native mcp` is a stdio MCP server (JSON-RPC 2.0). Its tools are `dev_status`,
  `devices`, `tree`, `inspect` (one element: rules, owners and source, native decisions), `highlight`, `open_source`,
  `tap`, `type`, `dialog`, `scroll`, `screenshot` (returns an image), `navigate`, `reload` and
  `logs` (app console plus `next dev` output). It looks up the session on every call, so it can start
  before `dev` and keeps working across restarts. Text that comes from the app is wrapped in
  `<untrusted-app-content>`.

Wire it into Claude Code from the app's directory:

```sh
claude mcp add next-native -- npx next-native mcp
# another session or port:   claude mcp add next-native -- npx next-native mcp --companion http://localhost:3102
```

Then start `npx next-native dev ios` in a terminal and ask the agent to, for example, "open /about
in the app and screenshot it".

* **Skill:** `skill/next-native/SKILL.md` (with its `references/`) is an agent skill that tells agents how next-native
  works (commands, config, web islands, the tab bar, safe areas, device APIs, native code, gotchas). `npx next-native
  init` installs it (a block in `AGENTS.md`, and `.claude/skills/next-native` (Claude Code) and `.agents/skills/next-native`
  (Codex, GitHub Copilot, Cursor, Gemini CLI, Amp, OpenCode) linked to the installed copy); by hand, `mkdir -p
  .claude/skills && ln -s <next-native>/skill/next-native .claude/skills/next-native`, the same for `.agents/skills`. `next-native doctor`
  checks for it and prints both.
* **HTTP** (what the CLI and MCP use): `GET /__nn/status`, `GET /__nn/logs?since=`,
  `GET /__nn/agent/devices`, `POST /__nn/agent/<method>[?device=][&timeout=<ms>]` with a JSON body of params,
  `GET /__nn/agent/screenshot.png` and `POST /__nn/inspector/open` (`{file, line, column}`). The shell itself also reads
  `GET /__nn/server-references.json` (dev Server Action ids) and, while inspecting, `GET /__nn/styles-debug.json`.
  Chrome DevTools discovers shells at `GET /json/list` and attaches to `/devtools/page/<device id>`.

## Generated files (`.next-native/`)

`.next-native/` is in the app's directory. The CLI finds the app
from the working directory: the nearest directory with `next-native.config.json` or a next.config, or, at a
workspace root, the workspace's one next-native app. It decides this layout (`src/cli/project.ts`). Other tools
should take paths from here instead of inventing their own. Keep it out of git: `init` and `link` append
`/.next-native/` to the app's `.gitignore` (`dev` and `build` too for an app linked to a checkout; create-next-app's
does not list it); otherwise add that line yourself.

| Path | What |
|---|---|
| `ios/bundle-release/` | **The** release `nn` bundle. Every release build embeds it, and the dev shell embeds it as a fallback. Make it on its own with `build ios --bundle-only [--skip-next-build]`. |
| `ios/generated/NNGenerated.swift` | native module and override registration |
| `android/generated/NNGenerated.kt` | Android: native module and override registration (and the app Kotlin's hash for `dev android`) |
| `ios/build/<debug\|release>-<sim\|device>/<Name>.app` | built apps (`NNNativeHash` in Info.plist decides rebuilds) |
| `ios/build/archive/<Name>.xcarchive`, `…/archive/export/<Name>.ipa` | `build ios --archive`: the App Store archive and its export |
| `ios/PrivacyInfo.xcprivacy` | the privacy manifest every iOS build copies to the app's root (runtime reasons + `ios.privacy`) |
| `ios/xcode/` | generated Xcode project for signed device builds. Its DerivedData (~1,300 directories) is in `~/.next-native/DerivedData/<Name>-<hash>`: every directory under the Next project slows `next dev`'s edits |
| `cache/react-compiler/` | the islands' React Compiler output per module version |
| (`~/.next-native/cache/ios/`, outside the app) | build-direct.sh's Yoga lib and Swift binaries, keyed by content: every checkout, worktree and app on the machine shares them, so a fresh checkout of an unchanged runtime compiles nothing (`NN_CACHE_DIR` overrides; Android's is `~/.next-native/cache/android/`). Each grows by ~10 MB per runtime version × app × config; after a build the CLI deletes the least recently used entries beyond `NN_CACHE_MAX_MB` (default 1024) per directory, at most once a day and never one used that day |
| `dev/islands.js`, `dev.json` | dev session: islands watch build, session descriptor |
| `artifacts/` | screenshots |
| `simulator.json` | the simulator `dev ios` used last for this app (its own; other sessions' claims live in `~/.next-native/sims/`) |

`.next-native/bundle-release/` (without `ios/`) is written by the compiler's own test suite. Nothing in the CLI reads it.

## Tests

From `packages/next-native/` in a checkout, run the following suites.

```sh
node --experimental-strip-types --no-warnings --test src/cli/test/*.test.ts       # CLI
npm test                                                                          # compiler
```
