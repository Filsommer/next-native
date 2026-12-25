// react-aria-components in the islands bundle (SPEC §10.1): React Aria's components and contexts without its DOM
// hooks, on next-native's native overlays, menus and sliders (compiler/react-aria.ts resolves the app's imports here;
// the web bundle keeps the real package). A module that uses a part this file does not export keeps the real
// react-aria-components, which the DOM scan makes a web island.
import { createElement } from "react";
import { I18nProvider, useLocale, isRTL } from "react-aria/I18nProvider";
import { SSRProvider } from "react-aria/SSRProvider";
import { useListData } from "react-stately/useListData";
import { useTreeData } from "react-stately/useTreeData";
import { useAsyncList } from "react-stately/useAsyncList";

export {
  DEFAULT_SLOT, Provider, RouterProvider, composeRenderProps, useContextProps, useRenderProps, useSlottedContext, mergeProps, useId,
} from "./utils.js";
export {
  Button, ButtonContext, Pressable, Focusable, Link, LinkContext, ToggleButton, ToggleButtonContext, ToggleButtonGroup,
  ToggleButtonGroupContext, ToggleGroupStateContext, Checkbox, CheckboxButton, CheckboxField, CheckboxContext, CheckboxFieldContext,
  CheckboxGroup, CheckboxGroupContext, CheckboxGroupStateContext, Switch, SwitchButton, SwitchField, SwitchContext, SwitchFieldContext,
  RadioGroup, RadioGroupContext, RadioGroupStateContext, Radio, RadioButton, RadioField, RadioContext, RadioFieldContext,
  Label, LabelContext, Input, InputContext, TextArea, TextAreaContext, Text, TextContext, FieldError, FieldErrorContext,
  TextField, TextFieldContext, SearchField, SearchFieldContext, Group, GroupContext, Heading, HeadingContext, Header, HeaderContext,
  Keyboard, KeyboardContext, Separator, SeparatorContext, ProgressBar, ProgressBarContext, Meter, MeterContext, Form, FormContext,
  FormValidationContext, Breadcrumbs, Breadcrumb, BreadcrumbsContext,
} from "./controls.js";
export {
  DialogTrigger, Dialog, DialogContext, OverlayTriggerStateContext, Modal, ModalOverlay, ModalContext, Popover, PopoverContext,
  OverlayArrow, Tooltip, TooltipTrigger, TooltipContext, TooltipTriggerStateContext, PreviewTrigger,
} from "./overlays.js";
export {
  Collection, ListBox, ListBoxItem, ListBoxSection, ListBoxContext, ListStateContext, Section, Menu, MenuItem, MenuSection, MenuTrigger,
  SubmenuTrigger, MenuContext, MenuStateContext, RootMenuTriggerStateContext, Select, SelectValue, SelectContext, SelectStateContext,
  SelectValueContext, ComboBox, ComboBoxValue, ComboBoxContext, ComboBoxStateContext, ComboBoxValueContext, Autocomplete,
  AutocompleteContext, AutocompleteStateContext, SelectableCollectionContext, FieldInputContext, TagGroup, TagGroupContext, TagList,
  TagListContext, Tag, useFilter,
} from "./collections.js";
export {
  Disclosure, DisclosureGroup, DisclosurePanel, DisclosureContext, DisclosureStateContext, DisclosureGroupStateContext, Tabs, TabList,
  Tab, TabPanel, TabPanels, TabsContext, TabListStateContext, SelectionIndicator, SelectionIndicatorContext,
} from "./disclosure.js";
export {
  Slider, SliderTrack, SliderThumb, SliderFill, SliderOutput, SliderContext, SliderStateContext, SliderTrackContext, SliderOutputContext,
  SliderFillContext,
} from "./slider.js";
export {
  Table, TableHeader, Column, TableBody, TableFooter, Row, Cell, TableContext, TableStateContext, TableColumnResizeStateContext,
  ResizableTableContainer, useTableOptions,
} from "./table.js";
export {
  Calendar, RangeCalendar, CalendarGrid, CalendarGridHeader, CalendarHeaderCell, CalendarGridBody, CalendarCell, CalendarHeading,
  CalendarMonthPicker, CalendarYearPicker, CalendarContext, RangeCalendarContext, CalendarStateContext, RangeCalendarStateContext,
} from "./calendar.js";

export { I18nProvider, useLocale, isRTL, SSRProvider, useListData, useTreeData, useAsyncList };

/** VisuallyHidden: React Aria's clip styles (the element stays for screen readers). */
const HIDDEN = { border: 0, clip: "rect(0 0 0 0)", clipPath: "inset(50%)", height: "1px", margin: "-1px", overflow: "hidden", padding: 0,
  position: "absolute", width: "1px", whiteSpace: "nowrap" };
export function VisuallyHidden({ elementType = "div", isFocusable, style, children, ...rest }) {
  return createElement(elementType, { ...rest, style: { ...HIDDEN, ...style } }, children);
}
/** React Aria tracks the input modality for focus rings; native has one (touch) until a key press. */
export function setInteractionModality() {}
