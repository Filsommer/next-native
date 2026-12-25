# Presentation

## Overlays

Put `data-native-overlay="sheet"` on the popup. Otherwise set `presentation` in `next-native.config.json`
to one policy or an object keyed by `dialog`, `drawer`, `popover` and `tooltip`.
For example, `"presentation": { "dialog": "system", "tooltip": "none" }`. Unknown keys and values
warn and are ignored. A Sheet built from Dialog uses the `dialog` key.
A specific popup option wins. Styled menus and selects keep your design even with `"system"`.
For the phone’s menu use Native Select (`<select>`). The old `data-native-overlay="menu"` has no effect.

* `auto` uses the configured default, then the web appearance for ordinary popups.
  Drawers use a native sheet. Touch alone does not open a tooltip.
* `system` lets the platform choose by kind and width. A phone can use a sheet where a tablet
  uses a popover or centered modal. `sheet`, `popover` and `modal` explicitly request those surfaces.
* Use `callout` for tooltips. `inline` keeps markup in the page.
  `none` suppresses the overlay and requests dismissal. A controlled popup that stays open releases focus and Back.
* Keep a Drawer open with `modal={false}` for a persistent sheet. The page remains interactive.
  Handle `onOpenChange` and supply an accessible close action. See [UI libraries](writing-code.md).

## Routes

Use `routes` for history entries. The web keeps the ordinary page.

```json
{
  "routes": {
    "/login": "fullScreenModal",
    "/filters": { "presentation": "formSheet", "detents": ["medium", "fit", "large"], "grabber": true, "cornerRadius": 24 },
    "/photo/[id]": { "presentation": "transparentModal", "overInitial": true }
  }
}
```

Each `routes` entry takes a string or an object with `presentation`. The compiler also accepts `card` for `push`,
and `full-screen-modal`, `form-sheet` and `transparent-modal` for their camelCase equivalents. Patterns start
with `/`. A literal outranks `[id]` or `*` (one segment), then `[...slug]` (one or more), then `[[...slug]]`
or `**` (zero or more). Route groups drop out. A trailing slash is optional. `overInitial` defaults to false.
`grabber` is boolean and `cornerRadius` a nonnegative number. A sheet accepts one detent or an array.
Fractions including numeric strings must be greater than zero and at most one. Repeated stops collapse.
A link's `data-native-presentation` accepts the config spellings plus `fullscreen`, `sheet` and `none`
(normal push). Its `data-native-detents` is a comma-separated string. These extra spellings are link-only.

`push` is ordinary navigation. `fullScreenModal` covers the tabs. `transparentModal` lets the page
draw the backdrop. Only `formSheet` takes `detents`. Use percentages up to `100%`, fractions,
`medium` (half), `fit` (measured content) or `large` (maximum). The first valid stop opens.
Invalid detents warn. Invalid grabber or radius values are dropped silently.
For example, `<Link href="/filters" data-native-presentation="form-sheet" data-native-detents="50%,fit">Filters</Link>`.
A web island's link follows the route config. Cold entry normally opens a page. `overInitial: true`
presents over the initial route on cold launch or the current page on a deep link.

Back or a link back dismisses a modal. Forward restores it. A sheet can also be dragged down.
[Traversal guards](navigation.md#back-and-pending-ui) can cancel dismissal. An intercepted `@modal`
uses its own sheet with the configured style. On Android a presented route gets a separate copy of
shared layout state. iOS shares it. Use a store outside React for state that must cross both screens.
