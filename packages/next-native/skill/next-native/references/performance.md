# Performance: patterns that are slow in next-native and why

Measure a release build with the same data and gestures on each target phone. Record three things together:
scroll movement, time from tap to visible response and age of the value on screen. On iOS, synchronous
JavaScript normally shares the UI thread. On Android, a list can keep moving while JavaScript and layout
queue up on `nn-core`. [Development meters](debugging.md#performance-meters) help locate work.
A JavaScript callback or a native label assignment alone cannot tell you when a frame appeared.

## Live lists in 1.0

Allow for roughly **3–6× the web time** on the JavaScript work in these 76-row probes.
An iPhone 17 Pro took a median 23.78 ms per fixed-price row pass versus 8.50 ms in WKWebView.
With changing prices the medians were 23.28 and 6.00 ms (3.88×), with 386 repeated row
calls on native. On a budget Android phone (Redmi), a standalone NDK Hermes runner with Intl off took
34.50 ms per React reconciliation tick versus 6.33 ms in WebView V8. Both measurements
end before presentation. The app uses JavaScriptCore without JIT on iOS and an interpreter
on Android. The probes do not isolate the engine from all other costs.

In physical Redmi builds, touch release to first frame end after the update took
87.4–91.4 ms at the median and 114.3–128.9 ms at p95, excluding panel presentation.
Separate Realtime and Data replays used 68–81% of one core with frame-time p99 of 53–150 ms.

Keep live subscriptions close to each value. Batch visual updates only if the resulting data
age is acceptable. On a cold mount, record time to the first timer separately from message
arrival. In a 76-row fixture this wait was 237–417 ms on the API 37 emulator and 54–77 ms
on the iOS 27 simulator. On a loaded host, the same emulator fixture waited 2,533–4,320 ms
in six runs. A separate instrumented initial layout flush took 1,146 ms.
A stream opened in an effect can queue data during first layout.
Opening it one turn later separates those costs in a test but delays the connection.

Measure release builds on hardware. On a busy Mac, dev may detect a dropped event only on
the next metadata scan and a full rebuild can reset state. After 1.0, planned experiments
include V8 and Static Hermes, moving the iOS document and JS work off the UI thread together,
and using Core Text for simple runs. Budget against today's runtime.

## A list rerenders when only one button changed

A parent subscription that follows the visible rows can publish a new array on every scroll step.
Fresh columns and callbacks defeat shallow prop comparison. Even an empty native commit can follow
a full React render. On a **physical iPhone 17 Pro**, an offline fixed-price list ran all 76 rows
twice per step over 32 steps. Median elapsed time from entering the first row to entering the last
was 23.78 ms in next-native and 8.50 ms in WKWebView. Native sent zero nonempty React batches.
These times include waits.

Subscribe in the smallest component that needs the value. Pass stable inputs to memoized rows.
For example, let the row bind its own ID so the parent can pass one shared action.

```tsx
"use client"

import { memo, useState } from "react"

const Seat = memo(function Seat({ id, selected, choose }: {
  id: string, selected: boolean, choose: (id: string) => void
}) {
  return (
    <li>
      <button type="button" aria-pressed={selected} onClick={() => choose(id)}>
        {id}
      </button>
    </li>
  )
})

export function Seats({ ids }: { ids: string[] }) {
  const [picked, choose] = useState<string>()
  return (
    <ul>
      {ids.map(id => <Seat key={id} id={id} selected={picked === id} choose={choose} />)}
    </ul>
  )
}
```

The state setter stays stable. If the action depends on other values, include those dependencies.
Ignoring changed functions in a comparator can invoke an old action. Test a tap after the data changes.
In a separate 76-seat fixture, 64 subscription window notifications produced 4,864 row calls
with fresh columns and actions, even with memoization. With both stable and rows memoized,
the notifications produced zero calls and disabling one seat produced one. Counts matched
Chrome 159, iOS 27 simulator and Android API 37 emulator. These counts measure calls only.

## A refresh rebuilds the feed or jumps to the top

[Virtualization](native-options.md#lists-and-refresh) limits native rows. A client `.map()` still runs
over the array each time the parent renders. Start with server rows and small interactive children,
or page the data. Use stable IDs and keep the list key across polls. Changing it deliberately
remounts the list. Test a refresh halfway down, append a page and check the same row and offset.

Both hosts now keep matching mounted client trees attached during data-only prop updates.
Previously UIKit could see zero content height between detaching and reattaching rows and
clamp the scroll offset. A **physical iPhone 17 Pro** release replay held 4,688 pt through
the first poll, reached the requested 5,130 pt during the second and added 80 rows.
That replay sampled programmatic scrolling every 50 ms. It cannot rule out shorter jumps,
changes due to a shorter list or stalls during a finger drag.

## A layout effect measures every edit

Reading `getBoundingClientRect()`, `offsetHeight` or `scrollHeight` after a write can force pending
layout before the next write. Both hosts reuse clean subtrees and text measurements where possible.
Each read still crosses into native code. If only final bounds matter, group writes, read once and
reuse the result until the layout changes. Keep intermediate reads when the next edit depends on them.

The table shows median callback time in milliseconds for **71 height edits** on the same fixture.
Each cell covers 28 samples on a shared Mac in a development round before a later rounding fix.
The native builds were offline releases, with debugging enabled on Android. Timing ends before paint.

| Rectangle reads during those edits | Chrome 159 | iOS 27 simulator | Android API 37 emulator |
|---|---:|---:|---:|
| After every edit | 2.50 | 25.75 | 33.66 |
| Eight reads | 1.60 | 8.91 | 19.40 |
| One final read | 1.50 | 6.42 | 15.55 |

## A price tick also updates every chart

A single unwrapped text run can reuse measurements when the digit mapping, width, line and baseline
still agree. Changing signs, fonts, wrapping, styles or SVG paths can require more work. Equal string
length proves little. Update only changed values. Avoid regenerating an unchanged path or updating
charts in a closed panel. Keep wrapping and accessibility intact when testing large text.

In a mixed watchlist replay on the **iOS 27 simulator and Android API 37 emulator**, both hosts
reused some measurements on 179 of 180 ticks. Zero ticks skipped the full commit. On a separate
76-price fixture, 16 iOS simulator launches yielded 6.24 ms before and 6.26 ms after the mixed
text change, from synchronous React update through a forced read. No repeatable gain there.

## A moving list sits under a full-screen blur

A visible backdrop filter can resample the moving content every frame. Try a smaller blurred region
or an opaque background. Android skips the filter under settled zero opacity. Animations can still
require it. In two **API 37 emulator** scroll traces with 76 streaming prices, Android missed
17/430 and 10/442 frame deadlines without blur, versus 104/367 and 92/386 with visible blur.
Those traces isolate a fixture. They cannot assign a live app's stalls to blur.

## Prices arrive late despite successful requests

Time the tap, profile readiness, list response, stream open, first message and visible update
separately. A long handler can delay the timer that opens a stream. An HTTP 200 can also carry
an incomplete profile and prevent subscription altogether. Check the required fields without
logging personal data. Verify reconnects separately from initial load.

In one signed-in **physical Android phone** release run, the first capture with ten prices came
19.45–21.24 seconds after the tap. Later retries stopped before the list loaded. In a separate
foreground loopback test, Chrome, iOS simulator and Android emulator each received 40 ordered
events across a reconnect in all three launches. That test omitted authentication. It establishes
neither signed-in performance nor a live phone speedup.
