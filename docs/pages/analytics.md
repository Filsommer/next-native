# Analytics

Use **Vercel Analytics** or **PostHog** to track screens in the app. Out of six tools we tested on iPhone and Android, only these two counted every screen.

Install them the same way you do on your website:

- [Vercel Analytics for Next.js](https://vercel.com/docs/analytics/quickstart)
- [PostHog for Next.js](https://posthog.com/docs/libraries/next-js), with `capture_pageview` set to `"history_change"` so every screen transition counts.

## Tell the app and the website apart

By default, traffic from the app looks like mobile browser traffic from your website. Use a helper to tell them apart:

```ts
export const surface = () =>
  navigator.userAgent.includes("NextNative") ? "app" : "web"
```

| Tool | How to send it |
| --- | --- |
| PostHog | Call `posthog.register({ surface: surface() })` once so it attaches to every event. |
| Vercel Analytics | Nothing to do. The app sets `surface` to `"app"` on every page view and event. |

In PostHog, group screens by path because Android can still report the previous screen’s title.

## Other tools

These keep working on your website, but don’t track screens reliably in the app yet:

| Tool | In the app |
| --- | --- |
| Mixpanel | Custom events arrive, but automatic page views don’t. |
| Sentry | Errors arrive, though the screen name can be wrong. |
| Datadog | Events arrive after about 30 seconds and always report the first screen. |
| Google Analytics | Nothing arrives. |

## Session replay

Web replay scripts can’t record native screens. PostHog’s iOS and Android SDKs can record them as screenshots, though adding them takes some [native code](native-code.md). Review what they capture first, because names and emails outside form inputs stay visible unless you mask them.
