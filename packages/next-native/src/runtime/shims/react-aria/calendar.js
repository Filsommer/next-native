// react-aria-components' Calendar and RangeCalendar (SPEC §10.1): react-stately's calendar state and
// @internationalized/date (no DOM), React Aria's heading / month / year picker hooks (no DOM either), and the grid's
// <table> with React Aria's cell attributes. A tap on a cell selects it (a range: the first tap anchors, the second ends
// it); the previous / next slots page by the visible duration.
import { cloneElement, createContext, createElement, forwardRef, useContext, useMemo } from "react";
import { createCalendar, getWeeksInMonth, isSameDay, isSameMonth, isSameYear, isToday, startOfWeek, toCalendarDate } from "@internationalized/date";
import { useCalendarState } from "react-stately/useCalendarState";
import { useRangeCalendarState } from "react-stately/useRangeCalendarState";
import { useLocale } from "react-aria/I18nProvider";
import { useDateFormatter } from "react-aria/useDateFormatter";
import { Provider, domProps, element, mergeProps, on, useContextProps, useId, usePress, useRenderProps } from "./utils.js";
import { ButtonContext, HeadingContext, TextContext, Heading } from "./controls.js";

export const CalendarContext = createContext(null);
export const RangeCalendarContext = createContext(null);
export const CalendarStateContext = createContext(null);
export const RangeCalendarStateContext = createContext(null);
const GridContext = createContext(null);

function useCalendarRoot(props, state, defaultClassName, ref) {
  const titleFormatter = useDateFormatter({ month: "long", year: "numeric", era: undefined, calendar: state.visibleRange.start.calendar.identifier, timeZone: state.timeZone });
  const title = titleFormatter.format(state.visibleRange.start.toDate(state.timeZone));
  const values = { state, isDisabled: !!props.isDisabled, isInvalid: !!state.isValueInvalid };
  const renderProps = useRenderProps({ ...props, values, defaultClassName });
  const prev = { onPress: () => state.focusPreviousPage(), isDisabled: props.isDisabled || state.isPreviousVisibleRangeInvalid(), "aria-label": "Previous" };
  const next = { onPress: () => state.focusNextPage(), isDisabled: props.isDisabled || state.isNextVisibleRangeInvalid(), "aria-label": "Next" };
  return element("div", {
    ...mergeProps(domProps(props), renderProps),
    ref, role: "application", "aria-label": [props["aria-label"], title].filter(Boolean).join(", "), slot: props.slot || undefined,
    "data-disabled": on(props.isDisabled), "data-invalid": on(state.isValueInvalid),
  }, props.render, values, createElement(Provider, { values: [
    [ButtonContext, { slots: { previous: prev, next } }],
    [HeadingContext, { "aria-hidden": true, level: 2, children: title }],
    [TextContext, { slots: { errorMessage: {} } }],
  ] }, renderProps.children));
}

export const Calendar = forwardRef(function Calendar(props, ref) {
  [props, ref] = useContextProps(props, ref, CalendarContext);
  const { locale } = useLocale();
  const state = useCalendarState({ ...props, locale, createCalendar: props.createCalendar || createCalendar });
  return createElement(Provider, { values: [[CalendarStateContext, state], [RangeCalendarStateContext, null], [CalendarContext, props]] },
    useCalendarRoot(props, state, "react-aria-Calendar", ref));
});

export const RangeCalendar = forwardRef(function RangeCalendar(props, ref) {
  [props, ref] = useContextProps(props, ref, RangeCalendarContext);
  const { locale } = useLocale();
  const state = useRangeCalendarState({ ...props, locale, createCalendar: props.createCalendar || createCalendar });
  return createElement(Provider, { values: [[RangeCalendarStateContext, state], [CalendarStateContext, null], [RangeCalendarContext, props]] },
    useCalendarRoot(props, state, "react-aria-RangeCalendar", ref));
});

const useAnyState = () => useContext(CalendarStateContext) || useContext(RangeCalendarStateContext);

export const CalendarGrid = forwardRef(function CalendarGrid(props, ref) {
  const state = useAnyState();
  const calProps = useContext(CalendarContext) || useContext(RangeCalendarContext) || {};
  const { locale } = useLocale();
  let startDate = state.visibleRange.start;
  if (props.offset) startDate = startDate.add(props.offset);
  const firstDayOfWeek = calProps.firstDayOfWeek;
  const dayFormatter = useDateFormatter({ weekday: props.weekdayStyle || "narrow", timeZone: state.timeZone });
  const weekDays = useMemo(() => {
    const weekStart = startOfWeek(startDate, locale, firstDayOfWeek);
    return [...new Array(7).keys()].map((i) => dayFormatter.format(weekStart.add({ days: i }).toDate(state.timeZone)));
  }, [startDate, locale, firstDayOfWeek, dayFormatter, state.timeZone]);
  const weeksInMonth = getWeeksInMonth(startDate, locale, firstDayOfWeek);
  const grid = { weekDays, startDate, weeksInMonth, firstDayOfWeek };
  const children = typeof props.children !== "function" ? props.children
    : [createElement(CalendarGridHeader, { key: "h" }, (day) => createElement(CalendarHeaderCell, null, day)),
      createElement(CalendarGridBody, { key: "b" }, props.children)];
  return createElement(GridContext.Provider, { value: grid }, element("table", {
    ...domProps(props), ref, role: "grid", "aria-readonly": state.isReadOnly || undefined, "aria-disabled": state.isDisabled || undefined,
    style: props.style, cellPadding: 0, className: props.className ?? "react-aria-CalendarGrid",
  }, props.render, null, children));
});

export const CalendarGridHeader = forwardRef(function CalendarGridHeader(props, ref) {
  const { weekDays } = useContext(GridContext);
  return element("thead", { ...domProps(props), ref, "aria-hidden": true, style: props.style, className: props.className ?? "react-aria-CalendarGridHeader" },
    props.render, null, createElement("tr", null, weekDays.map((day, key) => cloneElement(props.children(day), { key }))));
});

export const CalendarHeaderCell = forwardRef(function CalendarHeaderCell(props, ref) {
  return element("th", { ...domProps(props), ref, style: props.style, className: props.className || "react-aria-CalendarHeaderCell" }, props.render, null, props.children);
});

export const CalendarGridBody = forwardRef(function CalendarGridBody(props, ref) {
  const state = useAnyState();
  const { startDate, weeksInMonth } = useContext(GridContext);
  return element("tbody", { ...domProps(props), ref, style: props.style, className: props.className ?? "react-aria-CalendarGridBody" }, props.render, null,
    [...new Array(weeksInMonth).keys()].map((w) => createElement("tr", { key: w },
      state.getDatesInWeek(w, startDate).map((date, i) => (date ? cloneElement(props.children(date), { key: i }) : createElement("td", { key: i }))))));
});

export const CalendarCell = forwardRef(function CalendarCell({ date, ...props }, ref) {
  const state = useAnyState();
  const grid = useContext(GridContext);
  const currentMonth = grid ? grid.startDate : state.visibleRange.start;
  const isOutsideMonth = state.visibleDuration.days || state.visibleDuration.weeks ? false : !isSameMonth(currentMonth, date);
  const today = isToday(date, state.timeZone);
  const isSelected = state.isSelected(date);
  const isDisabled = state.isCellDisabled(date);
  const isUnavailable = state.isCellUnavailable(date);
  const isFocused = state.isCellFocused(date) && state.isFocused;
  const isOutsideVisibleRange = date.compare(state.visibleRange.start) < 0 || date.compare(state.visibleRange.end) > 0;
  const isInvalid = !!state.isValueInvalid && isSelected;
  let isSelectionStart = false, isSelectionEnd = false;
  if ("highlightedRange" in state && state.highlightedRange) {
    isSelectionStart = isSameDay(date, state.highlightedRange.start);
    isSelectionEnd = isSameDay(date, state.highlightedRange.end);
  }
  const dayFormatter = useDateFormatter({ day: "numeric", timeZone: state.timeZone, calendar: date.calendar.identifier });
  const formattedDate = dayFormatter.format(date.toDate(state.timeZone));
  const interactive = !isDisabled && !isUnavailable && !state.isReadOnly && !isOutsideMonth;
  const { pressProps, isPressed } = usePress({ isDisabled: !interactive, onPress: () => {
    if ("highlightedRange" in state) { state.selectDate(date); } else state.selectDate(date);
    state.setFocusedDate(date);
  } }, { readsPressed: typeof props.className === "function" });
  const values = { date, formattedDate, isHovered: false, isOutsideMonth, isFocusVisible: false, isSelectionStart, isSelectionEnd, isToday: today,
    isSelected, isFocused, isDisabled, isUnavailable, isOutsideVisibleRange, isInvalid, isPressed };
  const renderProps = useRenderProps({ ...props, defaultChildren: formattedDate, defaultClassName: "react-aria-CalendarCell", values });
  return createElement("td", { role: "gridcell", "aria-selected": isSelected || undefined, "aria-disabled": !interactive || undefined, "aria-invalid": isInvalid || undefined, ref },
    element("div", {
      ...mergeProps(domProps(props), pressProps, renderProps),
      role: "button", tabIndex: isOutsideMonth ? undefined : isFocused || state.isCellFocused(date) ? 0 : -1,
      "aria-disabled": !interactive || undefined, "aria-label": date.toDate(state.timeZone).toDateString(), hidden: isOutsideMonth && !props.children ? undefined : undefined,
      "data-focused": on(isFocused), "data-pressed": on(isPressed), "data-unavailable": on(isUnavailable), "data-disabled": on(isDisabled),
      "data-outside-visible-range": on(isOutsideVisibleRange), "data-outside-month": on(isOutsideMonth), "data-selected": on(isSelected),
      "data-selection-start": on(isSelectionStart), "data-selection-end": on(isSelectionEnd), "data-invalid": on(isInvalid), "data-today": on(today),
    }, props.render, values));
});

/** The months of the focused year, as React Aria's CalendarMonthPicker hands them to its render function. */
export function CalendarMonthPicker(props) {
  const state = useAnyState();
  const { locale } = useLocale();
  const f = useDateFormatter({ month: props.format || "short", calendar: state.focusedDate.calendar.identifier, timeZone: state.timeZone });
  const months = [];
  const n = state.focusedDate.calendar.getMonthsInYear(state.focusedDate);
  for (let i = 1; i <= n; i++) {
    const date = state.focusedDate.set({ month: i });
    const shown = date.calendar.getFormattableMonth ? date.calendar.getFormattableMonth(date) : date;
    months.push({ id: i, date, formatted: f.format(shown.toDate(state.timeZone)) });
  }
  let label = "Month";
  try { label = new Intl.DisplayNames(locale, { type: "dateTimeField" }).of("month"); } catch {}
  return props.children({ "aria-label": label, value: state.focusedDate.month, items: months,
    onChange: (key) => { if (key != null) state.setFocusedDate(months[Number(key) - 1].date); } });
}

/** `visibleYears` (20) years around the focused one, kept inside min / max. */
export function CalendarYearPicker(props) {
  const state = useAnyState();
  const { locale } = useLocale();
  const focused = state.focusedDate;
  const f = useDateFormatter({ year: (props.format && props.format.year) || "numeric",
    era: (props.format && props.format.era) || (focused.calendar.identifier === "gregory" && focused.era === "BC" ? "short" : undefined),
    calendar: focused.calendar.identifier, timeZone: state.timeZone });
  const visible = props.visibleYears || 20;
  let min = focused.subtract({ years: Math.floor(visible / 2) });
  let max = focused.add({ years: Math.ceil(visible / 2) - 1 });
  if (state.maxValue && max.compare(state.maxValue) > 0) { max = toCalendarDate(state.maxValue); min = max.subtract({ years: visible - 1 }); }
  if (state.minValue && min.compare(state.minValue) < 0) {
    min = toCalendarDate(state.minValue); max = min.add({ years: visible - 1 });
    if (state.maxValue && max.compare(state.maxValue) > 0) max = toCalendarDate(state.maxValue);
  }
  const years = [];
  let value = 0;
  for (let d = min; d.compare(max) <= 0 || isSameYear(d, max); d = d.add({ years: 1 })) {
    const item = d.compare(max) > 0 ? max : d;
    if (isSameYear(item, focused)) value = years.length;
    years.push({ id: years.length, date: item, formatted: f.format(item.toDate(state.timeZone)) });
    if (years.length > 400) break;
  }
  let label = "Year";
  try { label = new Intl.DisplayNames(locale, { type: "dateTimeField" }).of("year"); } catch {}
  return props.children({ "aria-label": label, value, items: years,
    onChange: (key) => { if (key != null) state.setFocusedDate(years[Number(key)].date); } });
}

export const CalendarHeading = forwardRef(function CalendarHeading(props, ref) {
  const { offset, format, className = "react-aria-CalendarHeading", ...rest } = props;
  const state = useAnyState();
  let start = state.visibleRange.start;
  if (offset) start = start.add(offset);
  const isDays = state.visibleDuration.days || state.visibleDuration.weeks;
  const f = useDateFormatter({ day: (format && format.day) || (isDays ? "numeric" : undefined), month: (format && format.month) || "long",
    year: (format && format.year) || "numeric", calendar: state.visibleRange.start.calendar.identifier, timeZone: state.timeZone });
  const shown = start.calendar.getFormattableMonth ? start.calendar.getFormattableMonth(start) : start;
  const text = isDays ? f.formatRange(start.toDate(state.timeZone), state.visibleRange.end.toDate(state.timeZone)) : f.format(shown.toDate(state.timeZone));
  return createElement(Heading, { ...rest, className, ref }, text);
});
