# Libraries

Keep using the npm packages you know (your website runs them unchanged). When building the app, next-native chooses how each package runs:

- **Native.** Components render as native views, and non-UI packages for state, data or forms run on the phone too.
- **WebView.** When a library needs a browser (like drawing on `<canvas>`), only that component runs in a small embedded browser while the rest of the page stays native.

Run `check` to inspect your app’s packages:

```sh
npx next-native check --all
```

In the app, tap **NN → Highlight** to outline WebViews in red. If a package fails, see [Troubleshooting](troubleshooting.md#a-component-doesnt-work).

## Packages we’ve tried

**148 of 150** examples matched Chrome on both the iPhone 17 Pro simulator and a budget Android phone (Redmi). **101** ran natively and **47** used a WebView.

We tested one interaction per package in production builds in December 2026. Other features and versions may behave differently.

### Native

`@ai-sdk/react`, `@apollo/client`, `axios`, `@base-ui/react`, `better-auth`, `chrono-node`, `class-variance-authority`, `classnames`, `clsx`, `cmdk`, `copy-to-clipboard`, `country-flag-icons`, `@datadog/browser-rum`, `date-fns`, `dayjs`, `embla-carousel-react`, `@emotion/react`, `file-saver`, `@floating-ui/react`, `formik`, `framer-motion`, `fuse.js`, `graphql-request`, `@heroicons/react`, `idb`, `idb-keyval`, `immer`, `input-otp`, `@internationalized/date`, `jotai`, `js-cookie`, `jszip`, `jwt-decode`, `ky`, `localforage`, `lucide-react`, `luxon`, `markdown-to-jsx`, `@mdx-js/react`, `minisearch`, `moment`, `@mui/icons-material`, `@mui/x-date-pickers`, `next-auth`, `next-intl`, `next-themes`, `nuqs`, `papaparse`, `@phosphor-icons/react`, `posthog-js`, `prism-react-renderer`, `qrcode.react`, `query-string`, `@radix-ui/react-dialog`, `@radix-ui/react-icons`, `react-aria-components`, `react-day-picker`, `react-error-boundary`, `react-helmet-async`, `react-hook-form`, `react-i18next`, `react-icons`, `react-intersection-observer`, `react-intl`, `react-markdown`, `react-number-format`, `react-redux`, `@react-spring/web`, `react-syntax-highlighter`, `react-textarea-autosize`, `react-toastify`, `react-transition-group`, `react-use-measure`, `react-window`, `recharts`, `@sentry/nextjs`, `socket.io-client`, `sonner`, `streamdown`, `styled-components`, `@supabase/ssr`, `@supabase/supabase-js`, `superjson`, `swr`, `@tabler/icons-react`, `tailwind-merge`, `tailwind-variants`, `@tanstack/react-form`, `@tanstack/react-query`, `@tanstack/react-table`, `@tanstack/react-virtual`, `use-debounce`, `@use-gesture/react`, `usehooks-ts`, `valibot`, `vaul`, `@vercel/analytics`, `@visx/shape`, `yup`, `zod`, `zustand`

### In a WebView

`@ant-design/icons`, `antd`, `canvas-confetti`, `d3`, `@dnd-kit/core`, `dompurify`, `downshift`, `firebase`, `gsap`, `@headlessui/react`, `@hello-pangea/dnd`, `hls.js`, `html-react-parser`, `html2canvas`, `jspdf`, `katex`, `@lexical/react`, `mapbox-gl`, `maplibre-gl`, `mermaid`, `@monaco-editor/react`, `@mui/material`, `@neoconfetti/react`, `react-chartjs-2`, `react-colorful`, `react-datepicker`, `react-dnd`, `react-draggable`, `react-dropzone`, `react-easy-crop`, `react-grid-layout`, `react-hotkeys-hook`, `react-leaflet`, `react-pdf`, `@react-pdf/renderer`, `react-resizable-panels`, `react-select`, `@react-three/fiber`, `shiki`, `sortablejs`, `@stripe/react-stripe-js`, `swiper`, `@tiptap/react`, `@uiw/react-codemirror`, `use-stick-to-bottom`, `@xyflow/react`, `yjs`

### Notes

| Package | What we checked |
| --- | --- |
| `@stripe/react-stripe-js` | The Card Element accepted a complete test card. We did not attempt a payment. |
| `firebase` | Password sign-in used a local Auth fixture. This check does not cover popups or redirects. |
| `react-pdf`, `@react-pdf/renderer` | We checked page two of a ticket and the generated ticket in PDFViewer. |
| `query-string` | We tested 10.0.1. Use 9.3 or later on Android. |
| `react-helmet-async` | A React 19 client title changed the screen document title. Navigation labels are separate. |
| `react-hotkeys-hook` | The shortcut needs a keyboard event with a physical key code. |
| `@datadog/browser-rum`, `posthog-js`, `@sentry/nextjs`, `@vercel/analytics` | Local collectors confirmed delivery. The Datadog check allows 40 seconds. |
| `web-vitals`, `@vercel/speed-insights` | The app ignores these website performance integrations. |
| `mapbox-gl` | We checked real street tiles, dragging, zooming and tapping a marker. You need your own Mapbox token. |
| `react-day-picker` | The date selection worked. On the Redmi, the Saturday column extended past the calendar background. |
| `@react-three/fiber` | The cube changed colour on both platforms. Both cut off part of the caption below it. |

### Does not work

`@vercel/speed-insights`, `web-vitals`

### Not tried on a phone yet

`check` expects `@uploadthing/react` to run natively.
