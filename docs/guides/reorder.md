# Reorder regression checks

[Read the guide](../pages/animations.md).

Try a vertical list and a horizontal strip with stable keys. Drag past the scroll edge and release. Verify item order after saving, and that scrolling outside the handle still works. See the [complete hook](../../packages/next-native/skill/next-native/references/reorder.md).

For Motion’s `Reorder.Group` use `axis="y"` for a column, `axis="x"` inside a horizontally scrolling wrapper and `axis="xy"` for a Motion 15 grid. Limit `touch-action: none` to the grip so the rest of the row can scroll. DOM drag libraries run in web islands and lack native page edge scrolling.
