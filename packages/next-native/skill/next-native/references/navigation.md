# Navigation

Use `Link` from `next/link` for a destination and `useRouter()` from `next/navigation` for an event handler.
Keep the route independent of how the user got there. A notification or a deep link can open it first.

| API | Options and behavior in a native client component |
|---|---|
| `<Link>` | `href` takes a string or an object with `pathname`, `query` (including array values) or `search`, and `hash`. If present, `as` supplies the destination. `replace` replaces history, `scroll={false}` preserves scroll, `transitionTypes` supplies transition names. See [prefetch](#prefetch). |
| Link events | `onClick` runs first. `onNavigate` runs for in-app navigation. Either can call `preventDefault()`. `target="_blank"` and external destinations open outside the router. `download` requests a share sheet. The shim consumes `locale` and `shallow` without implementing Pages Router behavior. `legacyBehavior` clones a single child and calls its click handler first. `passHref` also forwards the URL to a custom child in that mode. |
| `useLinkStatus()` from `next/link` | A descendant reads `{ pending }` for its link. For a button use `useTransition()`. |
| `router.push(href, options?)` / `router.replace(href, options?)` | Add or replace an entry. Options are `scroll` (default true) and `transitionTypes` (string array). `back()` and `forward()` traverse history. `refresh()` requests new server content. |
| `router.prefetch(href, options?)` | `kind` accepts `auto` (default), `shell`, `full`, `prefetch` or `navigation`. `onInvalidate` registers a callback for invalidation. With `experimental.gestureTransition`, `router.experimental_gesturePush(href, options?)` previews cached content but creates a history entry even if abandoned. Follow through with a push for fresh data. |
| Route state | `usePathname()` omits `basePath`. `useParams()` returns dynamic parameters. `useSearchParams()` returns `ReadonlyURLSearchParams`. Copy into `new URLSearchParams(…)` before editing. `useSelectedLayoutSegment(key?)` and `useSelectedLayoutSegments(key?)` read the active child or branch below the layout. The parallel slot key defaults to `"children"`. |
| Navigation signals | `redirect(url, type?)` and `permanentRedirect(url, type?)` use `RedirectType.push` or `RedirectType.replace` (client default). `notFound()`, `forbidden()` and `unauthorized()` throw HTTP fallback signals. Respect Next's feature flags. `unstable_rethrow(error)` preserves routing errors. The native `useServerInsertedHTML` hook does nothing. |
| History | `history.pushState` and `replaceState` can update the URL. Use `navigation.canGoBack` before `router.back()` in native code. A `navigate` listener can cancel a cancelable traversal via `preventDefault()`. `navigation.currentEntry` has a URL but no useful index. `navigation.back()` and `forward()` delegate to history. Use the router for destinations, not `intercept()` or `navigation.navigate()`. |

Use the App Router. The `next/router` compatibility module exists for libraries. Its `useRouter()` throws,
the singleton (`Router`, default export or `createRouter()`) does no navigation, `withRouter` returns the
component unchanged and `makePublicRouterInstance` returns its argument. `next/navigation` exports
`ServerInsertedHTMLContext` for compatibility. `useReportWebVitals` from `next/web-vitals` collects no native metrics.

Use a plain document link to view a file. With no server, `<a download>` shares the bundled file.
For a hosted file, Android can share the URL instead.
See [offline links and filenames](client-only.md#bundled-files). For in-page anchors,
test Back and Forward after navigating away. iOS restores the document history and
applies the fragment scroll after the destination mounts.

## Prefetch

In release, visible links can fetch the shell, with pressed links first. `prefetch={null}`, omitted,
`"auto"` and Next 16.5's `"shell"` request the default. Use `true` or `"prefetch"` for the page,
`"navigation"` for a navigation request and `false` to skip. A response that needs runtime data
can still leave just a shell. Development prewarming compiles routes separately.
In `next-native.config.json`, `prefetch.links` defaults to true. False disables automatic link requests
(including tabs and web islands). Explicit `router.prefetch` still works. `prefetch.tabs` defaults to
false. True prepares unvisited tabs after launch except those with an explicit prefetch choice.
Android renders them hidden. iOS loads modules and requests pages with dynamic holes.

## App entry and links

`initialRoute` defaults to `"/"`. A direct link can override it. Use [route groups and layouts](routes.md)
to separate a public home page from an app shell. [Tabs](app-shell.md) keep separate stacks. Use `basePath` in next.config for a subpath.
Pass app paths to Link. For system sign-in callbacks see [auth options](device-and-native-code.md#auth-options).

For universal links and App Links, set `links.domains` to host names
(`*.example.com` for subdomains, `?mode=developer` for iOS development). `links.paths` defaults to `["*"]`.
`links.exclude` wins first. Here `*` crosses slashes and `?` matches one character. `links.apps` adds other
identities with `ios.bundleId`, optional `ios.teamId`, or `android.applicationId` and `android.sha256CertFingerprints`.
Use the same identity fields for the app itself.

`@next-native/core/links` exports `appleAppSiteAssociation(config)` and `assetLinks(config)` as GET handler
factories. `appleAppSiteAssociationJSON` and `assetLinksJSON` return the corresponding data. `linksOf(config)`
validates and normalizes rules or returns null. `opensApp(path, links)` applies them. For custom tooling use
`hostOf(domain)`, `normalizedPath(path)`, `patternRegExp(pattern)`, `appleAppId(config)`, `androidApp(config)`,
`otherAppleAppIds(config, links)`, `otherAndroidApps(links)` and `fingerprint(value)` to normalize a signing hash.
Serve the GET handlers at `/.well-known/apple-app-site-association` and `/.well-known/assetlinks.json`
respectively. Rebuild and run `npx next-native doctor` after changing rules. Types are `LinksAppConfig`,
`LinkApp` and `Links`. See `docs/guides/universal-links.md` for hosting and signing.

## Back and pending UI

Use `startTransition(() => router.push(href))` to drive a button's pending state through navigation.
A refresh needs its own spinner. A query-only push keeps the component mounted and adds history
without an iOS swipe. Check [layout and tab behavior](app-shell.md) before relying on gestures.
For unsaved edits listen for `navigationType === "traverse"` and check `event.cancelable`.
Native Back needs a fresh user activation after cancellation. A push does not fire this guard.
Remove the listener on cleanup. The promises from `navigation.back()` and `forward()` resolve immediately.
