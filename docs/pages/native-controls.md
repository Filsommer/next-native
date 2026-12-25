# Native controls

Switches, sliders, selects and date fields use your CSS by default, so they match your website. You can also show the phone’s own controls instead, while browsers ignore those hints and leave your website unchanged.

## Switches and sliders

Add `native-look-platform` (from the [Tailwind import](styling.md#tailwind)) to show Apple’s control on iPhone and Android’s on Android. It works on shadcn/ui switches, similar libraries and sliders with a single handle:

```tsx
<Switch className="native-look-platform" />
```

## Selects and dates

Add `data-native-control="platform"` to a plain `<select>` or a date or time input:

```tsx
<input type="date" data-native-control="platform" />
```

On iPhone, `data-native-picker-style` picks the date style: `compact`, `inline` or `wheels`.

## Set it for a whole form

Both options inherit from a wrapper element around your controls, so you don’t need to mark each one. Override a single control back to your design with `native-look-web` or `data-native-control="web"`.

Menus and selects you style yourself always keep your design. See [Dialogs and sheets](presentation.md#menus-and-selects).
