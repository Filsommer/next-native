// `<input type=date|time|datetime-local|month|week>`, drawn as Chrome draws them: the value in the locale's format
// (or the placeholder segments `mm/dd/yyyy`, `--:-- --`) and the calendar or clock icon at the end, at Chrome's
// intrinsic width. A tap opens UIDatePicker in a popover, as Mobile Safari does
// (`month` on iOS 17.4+ picks year and month; `week` picks a day of the week); closing it commits the value with
// `input` then `change` (Clear empties it). min/max bound the picker, `step` snaps the value (and sets the minute
// interval of time wheels). HTML's value sanitization, numbers and display strings: NNDateValue (validity uses them).
// Android: forms/NNDateValue.kt + NNControl.kt kind DATE (lockstep).

import UIKit

final class NNDateControl: NNDrawnControl {
    let kind: NNDateValue.Kind
    private var current = ""
    private var dirty = false

    init(element: NNElement, document: NNDocument, kind: NNDateValue.Kind) {
        self.kind = kind
        super.init(element: element, document: document)
        contentMode = .redraw
        isUserInteractionEnabled = false // taps reach the document: the click's default action opens the picker
        current = kind.sanitize(Self.string(element.props["value"]) ?? Self.string(element.props["defaultValue"]) ?? "")
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override var value: String {
        get { current }
        set { set(kind.sanitize(newValue)) }
    }

    override func reset() {
        dirty = false
        let serverRendered = (element?.id ?? 0) < 0 // its `value` is the default, as in HTML
        if !isControlled { set(kind.sanitize(string("defaultValue") ?? (serverRendered ? string("value") : nil) ?? "")) }
    }

    @discardableResult
    override func focus() -> Bool { false } // the picker opens on tap; there is no keyboard focus

    // MARK: - The platform look (`--native-look: platform`, Style/NNNativeLook)

    /// The UIDatePicker shown in place of the field, in `--native-picker-style` (compact: the system's date / time
    /// buttons opening its own calendar or wheels; inline: the calendar in the page; wheels): the user operates it, and
    /// each change commits the value with `input` then `change`. It always shows a date: an empty input shows today
    /// (within min / max) and stays empty until one is picked.
    private var platformPicker: UIDatePicker?
    private var platformStyle: UIDatePickerStyle?
    private var platformLook: Bool { NNNativeLook.usesWidget(style) && kind != .month && kind != .week }

    private func updatePlatform() {
        guard platformLook else {
            if let p = platformPicker { p.removeFromSuperview(); platformPicker = nil; platformStyle = nil; isUserInteractionEnabled = false; invalidateSize() }
            return
        }
        let p = platformPicker ?? UIDatePicker()
        let fresh = platformPicker == nil
        if fresh {
            platformPicker = p
            p.addTarget(self, action: #selector(platformChanged), for: .valueChanged)
            addSubview(p)
            isUserInteractionEnabled = true // the picker takes its touches
        }
        configure(p)
        let style: UIDatePickerStyle = switch NNNativeLook.pickerStyle(self.style) {
        case "inline": kind == .time ? .wheels : .inline // (no inline clock: the wheels)
        case "wheels": .wheels
        default: .compact
        }
        p.preferredDatePickerStyle = style // (configure set the popover's)
        if platformStyle != style { platformStyle = style; invalidateSize() }
        p.clipsToBounds = style != .compact // wheels and a calendar keep a minimum width of their own: never past the box
        p.isEnabled = !disabled && !flag("readOnly")
        p.tintColor = color(self.style, .accentColor)
        if fresh { invalidateSize() }
        setNeedsLayout()
    }

    @objc private func platformChanged() { picked(platformPicker?.date) }

    private var platformSize: CGSize {
        guard let p = platformPicker else { return .zero }
        let fit = p.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize)
        return CGSize(width: ceil(max(fit.width, p.intrinsicContentSize.width)), height: ceil(max(fit.height, p.intrinsicContentSize.height)))
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let p = platformPicker else { return }
        let content = bounds.inset(by: insets), size = platformSize
        // compact: the buttons at the start; inline and wheels: the content box's width
        p.frame = p.preferredDatePickerStyle == .compact
            ? CGRect(x: content.minX, y: content.midY - size.height / 2, width: min(size.width, content.width), height: size.height)
            : CGRect(x: content.minX, y: content.minY, width: content.width, height: max(size.height, content.height))
    }

    override func styleChanged(_ s: NNComputedStyle) { updatePlatform(); setNeedsDisplay() }

    override func propsChanged(_ props: NNObject, old: NNObject) {
        if let v = string("value"), props["value"] != old["value"] { set(kind.sanitize(v)) }
        else if !dirty, props["value"] == nil, props["defaultValue"] != old["defaultValue"] { set(kind.sanitize(string("defaultValue") ?? "")) }
        invalidateSize()
        if platformPicker != nil { updatePlatform() }
        setNeedsDisplay()
    }

    private func set(_ v: String) {
        guard v != current else { return }
        current = v
        if let p = platformPicker, let d = kind.date(v), p.date != d { p.date = d }
        setNeedsDisplay()
    }

    private var withSeconds: Bool { kind.showsSeconds(current, step: NNFormControl.number(prop("step"))) }

    // MARK: - Drawing (Chrome's parts: the fields' text, then the picker indicator at the end)

    /// Chrome's picker indicator: 1em + 4 px square for the calendar, 1em + 7 px for the clock, 8 px after the fields;
    /// `::-webkit-calendar-picker-indicator` (the control-thumb atom) may remove it (`display: none`) or fade it.
    private var indicator: (size: CGFloat, gap: CGFloat, alpha: CGFloat) {
        let p = part(.controlThumb)
        if p?.display == "none" { return (0, 0, 0) }
        let em = (font.pointSize).rounded()
        let alpha = CGFloat(p?[.opacity].number ?? 1)
        return kind == .time ? (em + 7, 8, alpha) : (em + 4, 0, alpha)
    }

    override func sizeThatFits(_ size: CGSize) -> CGSize {
        if let p = platformPicker { // inline and wheels fit the width offered (a calendar or wheels narrower than their own;
            // a min-content measurement gets none: compressible, as a form control's percentage width in Chrome)
            let own = platformSize
            if p.preferredDatePickerStyle == .compact || !size.width.isFinite { return own }
            return CGSize(width: min(own.width, max(0, size.width)), height: own.height)
        }
        let attrs: [NSAttributedString.Key: Any] = [.font: font]
        let w = { (s: String) in (s as NSString).size(withAttributes: attrs).width }
        let edit = NNDateValue.editWidth(kind, seconds: withSeconds, locale: .current, measure: w)
        let i = indicator
        return CGSize(width: ceil(edit + i.gap + i.size), height: max(lineHeight + 2, i.size))
    }

    override func draw(_ rect: CGRect) {
        guard platformPicker == nil else { return } // the UIDatePicker draws it
        let content = bounds.inset(by: insets)
        let text = current.isEmpty ? kind.placeholder(seconds: withSeconds, locale: .current)
            : kind.display(current, seconds: withSeconds, locale: .current)
        let attrs = textAttributes
        let size = (text as NSString).size(withAttributes: attrs)
        let i = indicator
        let textRect = CGRect(x: content.minX + 1, y: content.midY - size.height / 2, width: max(0, content.width - i.size - i.gap - 1), height: size.height)
        (text as NSString).draw(with: textRect, options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine], attributes: attrs, context: nil)
        guard i.size > 0, i.alpha > 0 else { return }
        let config = UIImage.SymbolConfiguration(pointSize: font.pointSize * 0.9, weight: .regular)
        guard let icon = UIImage(systemName: kind == .time ? "clock" : "calendar", withConfiguration: config)?
            .withTintColor(color(style) ?? .label, renderingMode: .alwaysOriginal) else { return }
        let box = CGRect(x: content.maxX - i.size, y: content.midY - i.size / 2, width: i.size, height: i.size)
        icon.draw(in: CGRect(x: box.midX - icon.size.width / 2, y: box.midY - icon.size.height / 2, width: icon.size.width, height: icon.size.height),
                  blendMode: .normal, alpha: i.alpha)
    }

    // MARK: - The picker

    /// A tap (the click's default action), `showPicker()`: the popover with the platform picker.
    @discardableResult
    override func showPicker() -> Bool {
        guard platformPicker == nil else { return false } // the platform look's picker is on the page
        guard let element, !NNForms.isDisabled(element), !flag("readOnly"), presentedPicker == nil,
              let presenter = NNIslandsRuntime.shared.presentingViewController else { return false }
        let picker = NNDatePickerController(control: self)
        picker.modalPresentationStyle = .popover
        if let pop = picker.popoverPresentationController {
            pop.sourceView = window != nil ? self : presenter.view
            pop.sourceRect = window != nil ? bounds : CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1)
            pop.permittedArrowDirections = [.up, .down]
            pop.delegate = picker
        }
        presentedPicker = picker
        presenter.present(picker, animated: true)
        return true
    }

    fileprivate weak var presentedPicker: NNDatePickerController?

    #if DEBUG
    /// Automation `type`: the open picker set to `value` and closed with Done; without one, as if it had been.
    func choose(_ v: String) {
        if let presentedPicker { presentedPicker.choose(v) } else { commit(kind.sanitize(v)) }
    }
    #endif

    fileprivate func configure(_ p: UIDatePicker) {
        p.calendar = NNDateValue.calendar
        p.timeZone = NNDateValue.calendar.timeZone
        p.locale = .current
        switch kind {
        case .time:
            p.datePickerMode = .time
            p.preferredDatePickerStyle = .wheels
            if let step = NNFormControl.number(prop("step")), step >= 60, step.truncatingRemainder(dividingBy: 60) == 0,
               Int(step / 60) <= 30, 60 % Int(step / 60) == 0 { p.minuteInterval = Int(step / 60) }
        case .datetimeLocal:
            p.datePickerMode = .dateAndTime
            p.preferredDatePickerStyle = .inline
        case .month:
            if #available(iOS 17.4, *) { p.datePickerMode = .yearAndMonth; p.preferredDatePickerStyle = .wheels }
            else { p.datePickerMode = .date; p.preferredDatePickerStyle = .inline }
        case .date, .week:
            p.datePickerMode = .date
            p.preferredDatePickerStyle = .inline
        }
        if let min = string("min").flatMap(kind.date) { p.minimumDate = min }
        if let max = string("max").flatMap(kind.date) { p.maximumDate = max }
        p.date = kind.date(current) ?? clampedNow
    }

    /// Today (now for times) inside min/max: where an empty field's picker starts.
    private var clampedNow: Date {
        var now = Date()
        now = kind == .time ? Date(timeIntervalSince1970: now.timeIntervalSince1970.truncatingRemainder(dividingBy: 86400)) : now
        // the floating value of the wall clock: today's local fields read as UTC
        let local = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: Date())
        if kind != .time, let d = NNDateValue.calendar.date(from: local) { now = d }
        if kind == .time, let d = NNDateValue.calendar.date(from: DateComponents(year: 1970, month: 1, day: 1, hour: local.hour, minute: local.minute)) { now = d }
        if let min = string("min").flatMap(kind.date), now < min { return min }
        if let max = string("max").flatMap(kind.date), now > max { return max }
        return now
    }

    /// The picker closed: the chosen date (nil: Clear) becomes the value, snapped to `step` and inside min/max.
    fileprivate func picked(_ date: Date?) {
        commit(date.map { kind.snapped(kind.string(from: $0, seconds: withSeconds), min: string("min"), max: string("max"),
                                        step: NNFormControl.number(prop("step")), base: string("defaultValue") ?? string("value")) } ?? "")
    }

    /// A user's change: input then change (as a task: UIKit's callback), and a value React controls goes back to its
    /// prop when the handlers did not take it.
    func commit(_ v: String) {
        guard v != current else { return }
        set(v)
        dirty = true
        NNEventLoop.afterEvent { [weak self] in
            guard let self, let el = element, let document else { return }
            document.dispatch("input", at: el)
            document.dispatch("change", at: el)
            if isControlled, let prop = string("value"), kind.sanitize(prop) != current { set(kind.sanitize(prop)) }
        }
    }
}

/// The popover: the date picker over a Clear | Done bar. Dismissing it (Done, a tap outside) commits.
final class NNDatePickerController: UIViewController, UIPopoverPresentationControllerDelegate {
    private weak var control: NNDateControl?
    let picker = UIDatePicker()
    private var cleared = false
    private var done = false

    init(control: NNDateControl) {
        self.control = control
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        control?.configure(picker)
        let bar = UIToolbar()
        bar.items = [UIBarButtonItem(title: "Clear", style: .plain, target: self, action: #selector(clear)), .flexibleSpace(),
                     UIBarButtonItem(barButtonSystemItem: .done, target: self, action: #selector(finish))]
        let stack = UIStackView(arrangedSubviews: [picker, bar])
        stack.axis = .vertical
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 8),
            stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -8),
            stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 8),
            stack.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
        ])
        let fit = stack.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize)
        preferredContentSize = CGSize(width: max(fit.width + 16, 320), height: fit.height + 8)
    }

    @objc private func clear() { cleared = true; finish() }

    @objc private func finish() {
        dismiss(animated: true)
        settle()
    }

    private func settle() {
        guard !done else { return }
        done = true
        control?.picked(cleared ? nil : picker.date)
    }

    func adaptivePresentationStyle(for controller: UIPresentationController, traitCollection: UITraitCollection) -> UIModalPresentationStyle { .none }
    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { settle() }

    #if DEBUG
    /// Automation: the picker set to `value` (the wire format), then closed as Done does ("" is Clear).
    func choose(_ value: String) {
        if value.isEmpty { cleared = true } else if let d = control?.kind.date(value) { picker.date = d }
        finish()
    }
    #endif
}

/// The value formats of the date and time inputs (HTML §2.3.5 and §4.10.5.1): parsing, sanitization, the numbers
/// valueAsNumber and step use, and Chrome's display strings in the device's locale.
enum NNDateValue {
    /// Floating dates: the wire values have no time zone, so the picker and the conversions use UTC throughout.
    static let calendar: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }()

    enum Kind: String {
        case date, time, datetimeLocal = "datetime-local", month, week

        init?(type: String) { self.init(rawValue: type) }

        /// The value as Chrome sanitizes it: a valid string as written, else ""; datetime-local normalized (`T`, a
        /// 4-digit year, seconds and milliseconds only when not zero).
        func sanitize(_ s: String) -> String {
            guard let c = components(s) else { return "" }
            return self == .datetimeLocal ? format(c, seconds: false) : s
        }

        /// valueAsNumber: ms since 1970-01-01 (date, datetime-local, week: its Monday), ms since midnight (time),
        /// months since 1970-01 (month).
        func number(_ s: String) -> Double? {
            guard let c = components(s) else { return nil }
            if self == .month { return Double((c.year! - 1970) * 12 + c.month! - 1) }
            return NNDateValue.calendar.date(from: c).map { $0.timeIntervalSince1970 * 1000 }
        }

        func string(fromNumber n: Double, seconds: Bool) -> String {
            guard n.isFinite else { return "" }
            if self == .month {
                // Chrome's month range, 0001-01 ... 275760-09 (DateComponents' kMinimumYear / kMaximumYear): outside it the
                // value is "" (MAIN trapped in Int(...) past Int's range; 9999 as the last year refused 10000-01 ... 275760-09)
                guard n >= -23628, n <= 3285488 else { return "" }
                let m = n.rounded(.down).saturatingInt
                let y = 1970 + (Double(m) / 12).rounded(.down).saturatingInt
                return format(DateComponents(year: y, month: m - (y - 1970) * 12 + 1), seconds: false)
            }
            return string(from: Date(timeIntervalSince1970: n / 1000), seconds: seconds)
        }

        func date(_ s: String) -> Date? { components(s).flatMap { NNDateValue.calendar.date(from: $0) } }

        func string(from d: Date, seconds: Bool) -> String {
            if self == .week {
                var iso = Calendar(identifier: .iso8601)
                iso.timeZone = NNDateValue.calendar.timeZone
                let c = iso.dateComponents([.yearForWeekOfYear, .weekOfYear], from: d)
                return String(format: "%04d-W%02d", c.yearForWeekOfYear!, c.weekOfYear!)
            }
            let c = NNDateValue.calendar.dateComponents([.year, .month, .day, .hour, .minute, .second, .nanosecond], from: d)
            return format(c, seconds: seconds || c.second != 0)
        }

        /// The step unit in the number's unit and the default step (HTML: days, seconds, months, weeks).
        var stepScale: Double { switch self { case .date: 86_400_000; case .month: 1; case .week: 604_800_000; default: 1000 } }
        var defaultStep: Double { self == .time || self == .datetimeLocal ? 60 : 1 }
        /// The default step base (week: the Monday 1970-W01, -259200000).
        var defaultBase: Double { self == .week ? -259_200_000 : 0 }

        /// Snapped to the nearest step from the step base (`min`, else the default value), inside min/max.
        func snapped(_ s: String, min: String?, max: String?, step: Double?, base: String?) -> String {
            guard var n = number(s) else { return s }
            let lo = min.flatMap(number), hi = max.flatMap(number)
            if let unit = stepUnit(step) {
                let b = lo ?? base.flatMap(number) ?? defaultBase
                n = b + ((n - b) / unit).rounded() * unit
                if let hi, n > hi { n -= unit }
                if let lo, n < lo { n += unit }
            }
            if let lo, n < lo { n = lo }
            if let hi, n > hi { n = hi }
            return string(fromNumber: n, seconds: showsSeconds(s, step: step))
        }

        /// The allowed value step in the number's unit; nil for `any`.
        func stepUnit(_ step: Double?) -> Double? {
            let s = step.flatMap { $0 > 0 ? $0 : nil } ?? defaultStep
            return s * stepScale
        }

        /// Chrome's stepMismatch from the step base: nil when `value` is on a step, else the two nearest valid values
        /// (with seconds when the step is not whole minutes). Not for `step=any`.
        func stepMismatch(_ value: String, step: Double?, base: Double) -> (String, String)? {
            guard let n = number(value), let unit = stepUnit(step) else { return nil }
            let k = ((n - base) / unit).rounded(.down)
            guard n - base != k * unit else { return nil }
            let seconds = step.map { $0 > 0 && $0.truncatingRemainder(dividingBy: 60) != 0 } ?? false
            return (string(fromNumber: base + k * unit, seconds: seconds), string(fromNumber: base + (k + 1) * unit, seconds: seconds))
        }

        /// Time fields show seconds when the value has them or the step is not whole minutes (Chrome).
        func showsSeconds(_ value: String, step: Double?) -> Bool {
            guard self == .time || self == .datetimeLocal else { return false }
            if let step, step > 0, step.truncatingRemainder(dividingBy: 60) != 0 { return true }
            return components(value).map { $0.second != 0 } ?? false
        }

        // MARK: parsing

        private func components(_ s: String) -> DateComponents? {
            switch self {
            case .date: return Self.date(Substring(s))
            case .month:
                let p = s.split(separator: "-", omittingEmptySubsequences: false)
                guard p.count == 2, p[0].count >= 4, p[1].count == 2, p.allSatisfy(Self.digits), let y = Int(p[0]), y > 0, let m = Int(p[1]), (1...12).contains(m) else { return nil }
                return DateComponents(year: y, month: m, day: 1)
            case .week:
                let p = s.split(separator: "-", omittingEmptySubsequences: false)
                guard p.count == 2, p[0].count >= 4, p[1].count == 3, p[1].first == "W", Self.digits(p[0]), Self.digits(p[1].dropFirst()), let y = Int(p[0]), y > 0, let w = Int(p[1].dropFirst()),
                      w >= 1, w <= Self.weeks(in: y) else { return nil }
                var iso = Calendar(identifier: .iso8601)
                iso.timeZone = NNDateValue.calendar.timeZone
                guard let monday = iso.date(from: DateComponents(weekday: 2, weekOfYear: w, yearForWeekOfYear: y)) else { return nil }
                return NNDateValue.calendar.dateComponents([.year, .month, .day], from: monday)
            case .time: return Self.time(Substring(s))
            case .datetimeLocal:
                guard let t = s.firstIndex(where: { $0 == "T" || $0 == " " }), var d = Self.date(s[..<t]), let time = Self.time(s[s.index(after: t)...]) else { return nil }
                d.hour = time.hour; d.minute = time.minute; d.second = time.second; d.nanosecond = time.nanosecond
                return d
            }
        }

        private static func digits(_ s: Substring) -> Bool { !s.isEmpty && s.allSatisfy { $0.isASCII && $0.isNumber } }

        private static func date(_ s: Substring) -> DateComponents? {
            let p = s.split(separator: "-", omittingEmptySubsequences: false)
            guard p.count == 3, p[0].count >= 4, p[1].count == 2, p[2].count == 2, p.allSatisfy(digits),
                  let y = Int(p[0]), y > 0, let m = Int(p[1]), (1...12).contains(m), let d = Int(p[2]), d >= 1 else { return nil }
            let days = [31, y % 4 == 0 && (y % 100 != 0 || y % 400 == 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
            return d <= days ? DateComponents(year: y, month: m, day: d) : nil
        }

        private static func time(_ s: Substring) -> DateComponents? {
            let p = s.split(separator: ":", omittingEmptySubsequences: false)
            guard p.count == 2 || p.count == 3, p[0].count == 2, p[1].count == 2, digits(p[0]), digits(p[1]), let h = Int(p[0]), (0...23).contains(h), let m = Int(p[1]), (0...59).contains(m) else { return nil }
            var sec = 0, ms = 0
            if p.count == 3 {
                let f = p[2].split(separator: ".", omittingEmptySubsequences: false)
                guard f[0].count == 2, digits(f[0]), let ss = Int(f[0]), (0...59).contains(ss), f.count <= 2 else { return nil }
                sec = ss
                if f.count == 2 {
                    guard (1...3).contains(f[1].count), digits(f[1]), let frac = Int(f[1]) else { return nil }
                    ms = frac * [100, 10, 1][f[1].count - 1]
                }
            }
            return DateComponents(year: 1970, month: 1, day: 1, hour: h, minute: m, second: sec, nanosecond: ms * 1_000_000)
        }

        /// ISO weeks in a year: 53 when it starts on a Thursday, or a Wednesday in a leap year.
        static func weeks(in y: Int) -> Int {
            let jan1 = NNDateValue.calendar.component(.weekday, from: NNDateValue.calendar.date(from: DateComponents(year: y, month: 1, day: 1))!)
            let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0)
            return jan1 == 5 || (leap && jan1 == 4) ? 53 : 52
        }

        // MARK: formatting

        private func format(_ c: DateComponents, seconds: Bool) -> String {
            let date = String(format: "%04d-%02d-%02d", c.year ?? 1970, c.month ?? 1, c.day ?? 1)
            var time = String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
            let ms = (c.nanosecond ?? 0) / 1_000_000
            if seconds || c.second != 0 || ms != 0 { time += String(format: ":%02d", c.second ?? 0) }
            if ms != 0 { time += "." + String(String(format: "%03d", ms).reversed().drop { $0 == "0" }.reversed()) } // Chrome: the fewest digits
            switch self {
            case .date: return date
            case .time: return time
            case .datetimeLocal: return date + "T" + time
            case .month: return String(format: "%04d-%02d", c.year ?? 1970, c.month ?? 1)
            case .week:
                return NNDateValue.calendar.date(from: c).map { string(from: $0, seconds: false) } ?? ""
            }
        }

        /// The locale's pattern of the fields Chrome shows (2-digit day and month, 4-digit year, 2-digit hours).
        func pattern(seconds: Bool, locale: Locale) -> String {
            func best(_ template: String) -> String { DateFormatter.dateFormat(fromTemplate: template, options: 0, locale: locale) ?? template }
            let time = best(seconds ? "jjmmss" : "jjmm").replacingOccurrences(of: #"(?<![hHkK])[hHkK](?![hHkK])"#, with: "$0$0", options: .regularExpression)
            switch self {
            case .date: return best("ddMMyyyy")
            case .time: return time
            case .datetimeLocal: return best("ddMMyyyy") + ", " + time
            case .month: return best("MMMMyyyy")
            case .week: return "'Week' ww, YYYY"
            }
        }

        /// The value in the locale's format ("05/07/2024", "01:45 PM", "May 2024", "Week 19, 2024").
        func display(_ value: String, seconds: Bool, locale: Locale) -> String {
            guard let d = date(value) else { return value }
            if self == .week { return "Week \(value.suffix(2)), \(value.prefix { $0 != "-" })" }
            let f = DateFormatter()
            f.calendar = NNDateValue.calendar
            f.timeZone = NNDateValue.calendar.timeZone
            f.locale = locale
            f.dateFormat = pattern(seconds: seconds, locale: locale)
            return f.string(from: d)
        }

        /// The empty field: each field's placeholder (`dd`, `mm`, `yyyy`, `--`; a month name's nine dashes).
        func placeholder(seconds: Bool, locale: Locale) -> String {
            Self.fields(pattern(seconds: seconds, locale: locale)).map { $0.literal ?? $0.placeholder(letters: self == .date || self == .datetimeLocal) }.joined()
        }

        /// Pattern runs: fields (letter runs) and literals (quoted text, punctuation).
        struct Field {
            var literal: String?
            var letter: Character = " "
            var count = 0
            /// Chrome's: `dd`, `mm`, `yyyy` in dates; dashes in times, months and weeks.
            func placeholder(letters: Bool) -> String {
                switch letter {
                case "d": return letters ? "dd" : "--"
                case "M", "L": return count >= 3 ? "---------" : letters ? "mm" : "--"
                case "y", "Y": return letters ? "yyyy" : "----"
                default: return "--"
                }
            }
        }

        static func fields(_ pattern: String) -> [Field] {
            var out: [Field] = []
            var quoted = false
            var literal = ""
            func flush() { if !literal.isEmpty { out.append(Field(literal: literal)); literal = "" } }
            for ch in pattern {
                if ch == "'" { quoted.toggle(); continue }
                if !quoted, ch.isLetter {
                    if let last = out.last, last.literal == nil, last.letter == ch, literal.isEmpty { out[out.count - 1].count += 1; continue }
                    flush()
                    out.append(Field(literal: nil, letter: ch, count: 1))
                } else {
                    literal.append(ch)
                }
            }
            flush()
            return out
        }
    }

    /// Chrome's width of the fields (its `-webkit-datetime-edit`): every field as wide as its widest value or its
    /// placeholder + 6 px (its 1 px padding on each side and 4 more), years room for six digits, the literals, + 1 px:
    /// fitted to Chrome 156's parts at 10–28 px in three fonts (report §2.1).
    static func editWidth(_ kind: Kind, seconds: Bool, locale: Locale, measure: (String) -> CGFloat) -> CGFloat {
        var width: CGFloat = 1
        let digit = measure("0")
        for f in Kind.fields(kind.pattern(seconds: seconds, locale: locale)) {
            if let literal = f.literal { width += measure(literal); continue }
            var widest: CGFloat
            switch f.letter {
            case "M" where f.count >= 3, "L" where f.count >= 3:
                let names = DateFormatter().with(locale).standaloneMonthSymbols ?? []
                widest = names.map(measure).max() ?? 0
            case "a": widest = max(measure("AM"), measure("PM"))
            case "y", "Y": widest = 6 * digit
            default: widest = 2 * digit
            }
            width += max(widest, measure(f.placeholder(letters: kind == .date || kind == .datetimeLocal))) + 6
        }
        return width
    }
}

private extension DateFormatter {
    func with(_ locale: Locale) -> DateFormatter { self.locale = locale; return self }
}
