# Layouts, streaming and Server Actions

## Layouts

A shared `layout.tsx` owns its providers and renders `children` plus any named parallel slots. Place the tab bar
in the lowest layout shared by its pages. A route group such as `(tabs)` adds no URL segment. A sibling outside
the group can cover the bar. For interception, render `modal` beside `children`, supply `@modal/default.tsx`
returning null, and keep the ordinary page for direct entry. See [route presentation](presentation.md).
A retained header changes [page motion](app-shell.md). For an iOS title that should move with the page, see `data-native-push="screen"` there.
An inner swap or query-only history entry has no iOS page swipe. Supply a Back control and a parent link for direct entry.

The root supplies `html` and `body`. Await `params` in server layouts. Read `searchParams` on a page
or use [route hooks](navigation.md) in a client child. A `template.tsx` gives the segment a fresh
instance. For `@slot` pass the matching prop, supply a direct-entry `default.tsx` and use
`(.)`, `(..)`, `(..)(..)` or `(...)` relative to route segments, ignoring slots and groups.
Keep state above a changing child. See [retention exceptions and cache settings](writing-code.md#route-state).

## Streaming

Use `loading.tsx` at the segment that can stall. It wraps the page and children below that layout.
If the layout itself awaits data, move the wait below a `<Suspense fallback={…}>` or cover it from above.
An async Server Component can suspend independently. A Client Component can read a promise from the server with
React `use(promise)` under the boundary. Keep `error.tsx` for failures. A matching retained layout can show its
child's fallback while the request is still open. Another layout needs its own fallback.

[Preloading and feedback](navigation.md) cover the first tap. [Release builds](releases.md) cover
`bake`, `launchSnapshot` and static shells. Dynamic data needs `serverUrl` and a host
that flushes chunks. With `experimental.useOffline` in `next.config`, `useOffline()` from `next/offline` follows
`navigator.onLine`. Without that flag it returns false. The shim passes `OfflineProvider` children through and ignores `dispatchOfflineChange()`. Handle failed requests separately from connectivity.

For streaming client responses, read `response.body` with `getReader()` or async iteration,
`tee()` it, or use `pipeThrough(new TextDecoderStream())`. `ReadableStream.from(iterable)` accepts sync and async
sources. `pipeTo` and `pipeThrough` accept `preventClose`, `preventAbort`, `preventCancel` and `signal`.
Cancel a reader or abort the fetch on unmount. Default readers work, BYOB readers do not. `WritableStream`
serializes writes. `TransformStream` can queue unread output. `TextEncoderStream` encodes strings.
`CompressionStream` and `DecompressionStream` take `gzip`, `deflate` or `deflate-raw`.
For a custom readable supply `start`, `pull`, `cancel` and optional `highWaterMark` (default 1).
Read with `read()`, `cancel(reason)`, `releaseLock()` or `values({ preventCancel })`. A writable
takes `start`, `write`, `close`, `abort` and optional `highWaterMark`. Use `getWriter()` for exclusive
access. A transform takes `start`, `transform`, `flush`, `cancel` and optional writable/readable strategies.

## Enter and validation

Use an explicit `<button type="submit">` and test with invalid and valid fields. In builds with implicit
submission support, Enter in a single-line input activates the first submit button in tree order.
A disabled first submitter blocks submission. Without a submitter, another single-line input blocks
submission even if disabled or read-only. Date and time pickers do not block it.
Use `enterKeyHint="next"` or `"previous"` for explicit field traversal. A textarea keeps its newline.
Test hardware keys separately from the software keyboard. See [long forms](writing-code.md#long-lists).

## Server Actions

For a mutation, mark the async function or action module `"use server"`. Authorize the caller on the server.
Use `action` on the form, `formAction` on the submit button or `action.bind(null, id)` to carry a parameter.
Read the submitted `FormData` by field name. A form using `useActionState(action, initialState)` passes the previous
state first. Read `pending` with `useFormStatus()` in a child of the form. Revalidate changed paths or tags on
the server and call `redirect` outside the catch block. For a deployment mismatch, see [updates](updates.md).

`Form` from `next/form` accepts a function action or a string URL. A string performs a GET with the fields
replacing the query. File fields contribute their names. `replace`, `scroll`, `prefetch={false}`, `ref` and
`onSubmit` work on that path. The shim drops `method`, `encType` and `target`. Use an HTML form for those.

Import a module-level action into a client file, or pass a server function as a prop.
An event handler can call it in `startTransition`. Use `useOptimistic` for a temporary result.
`useActionState(action, initialState, permalink?)` returns state, dispatch and pending.
`useFormStatus()` from `react-dom` reads the parent form's `pending`, `data`, `method` and `action`.
Use `refresh()`, `revalidatePath(path, type?)`, `updateTag(tag)` or `revalidateTag(tag, "max")`
from `next/cache` as appropriate. For a build that no longer recognizes an action, test
`unstable_isUnrecognizedActionError(error)` from `next/navigation`. Preserve the draft before
reloading. Avoid replaying a mutation blindly. Static exports cannot run actions.

```tsx
// app/settings/page.tsx
import { revalidatePath } from "next/cache"
import { saveMyName } from "./account" // your authenticated data access function

export default function Settings() {
  async function save(data: FormData) {
    "use server"
    const name = data.get("name")
    if (typeof name !== "string" || !name.trim()) return
    await saveMyName(name.trim())
    revalidatePath("/settings")
  }
  return <form action={save}><input name="name" required /><button>Save</button></form>
}
```
