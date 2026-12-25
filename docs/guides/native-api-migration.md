# Moving native behavior out of CSS

See the skill's [examples and migration table](../../packages/next-native/skill/next-native/references/native-options.md).

Upgrade the native binaries before shipping pages that depend on the new options. Existing CSS utilities and the
old screen attribute work for one minor release. Development builds name the replacement. Explicit local options
win over legacy CSS. Reserve `data-nn-*` for framework internals.

| Previous spelling | Use now |
|---|---|
| `--native-presentation`, `native-sheet` and related utilities | Put `data-native-overlay="sheet"` on the popup. Also accepts `auto`, `system`, `popover`, `modal`, `callout`, `inline` and `none`. Set `presentation` in config for defaults. |
| `--native-virtual-list`, including row classes | Move the decision to the container. `data-native-virtual-list="auto"`, `"on"` or `"off"` overrides config `virtualList` with the same choices. An explicit config value overrides old CSS. Auto starts at 64 eligible rows. On allows two. |
| `native-refresh` | Wrap the scrolling content in `<PullToRefresh>` from `@next-native/core/refresh`. Omit `onRefresh` for route refresh. Keep `--native-refresh-tint` for color. |
| `--native-haptic` | Set inherited `data-native-haptic="light"` on the button or group. Use `none` to mute, `auto` to reset or `@next-native/core/haptics` after an action. |
| `native-tabbar`, `native-tabbar-sidebar` and `native-tabbar-minimize*` | Use `<TabBar.Root look="system" minimize="on-scroll-down">`. Other looks are `web` and `sidebar`. Other minimize values are `never`, `on-scroll-up` and `automatic`. Android uses markup with `sidebar`. |
| `native-look-platform` on widgets and `--native-picker-style` | Use `data-native-control="platform"` or `"web"` for plain `<select>` and date or time inputs. Add `data-native-picker-style="compact"`, `"inline"` or `"wheels"`. See [control events](native-look.md). |
| Gesture inferred from `--native-segment-transition` | Put `data-native-back-swipe="auto"`, `"on"` or `"off"` around the layout's children. Auto follows the layout. To keep the old explicit slide behavior use on, for fade or none use off. Android Back still commits with preview off. |
| `data-nn-push="screen"` | Use `data-native-push="screen"` on the iOS layout. Keep `data-native-presentation` and `data-native-detents` on links. |

A popup set to `none` now requests closure and releases focus, accessibility modality and Back even if its parent
keeps it open. Replace responsive behavior classes with a prop chosen by the component.

Styled menus and selects always keep your design. Remove `native-menu`, `data-native-control="platform"` and
the `menu` or `system` overlay settings from them. Remove the `menu` and `select` keys from `presentation`.
App-wide `"system"` still applies to dialogs, drawers, popovers and tooltips. To use the phone’s menu,
switch to [Native Select](../pages/presentation.md) (`<select>`).

CSS keeps `--native-material`, `--native-glass-spacing`, `--native-scroll-edge`, `--native-ripple`,
`--native-refresh-tint`, `--native-tabbar-transition`, `--native-look` for switch and slider paint and
`--native-segment-transition` for motion.
