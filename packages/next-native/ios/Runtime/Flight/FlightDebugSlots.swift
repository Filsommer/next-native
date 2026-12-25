import Foundation

/// The dev inspector's hook into dev payloads (SPEC §13). A dev element tuple is
/// `["$", type, key, props, owner, stack, validated]`: `owner` references the ReactComponentInfo row of the server
/// component that created the element, `stack` the row with its creation stack. Next 16 sends those rows on React's
/// debug channel (its HMR socket), not in the payload. A parser made with `debugRequest` keeps them as
/// `props["$nnDebug"] = {r: request id, o: owner row, s: stack row}` (hex row ids), which the inspector resolves against
/// that request's debug rows. Off by default: release and prod payloads (4-slot tuples) never reach this.
enum FlightDebugSlots {
    static let key = "$nnDebug"

    /// `props` as JS gets them (an island's, an element's in a prop, a web island's server children): without the
    /// inspector's slots, which stay native. React would set them on a web island's DOM element ("Invalid attribute
    /// name: `$nnDebug`"). Props without them (release, prod) come back as they are.
    static func forJS(_ props: NNObject) -> NNObject {
        guard props[key] != nil else { return props }
        var p = props
        _ = p.removeValue(forKey: key)
        return p
    }

    static func prop(_ slots: [FlightValue], request: String) -> FlightValue? {
        func row(_ v: FlightValue?) -> FlightValue? {
            guard case .ref(let r)? = v, r.kind == .model, r.path.isEmpty, r.id >= 0 else { return nil }
            return .string(String(r.id, radix: 16))
        }
        var o: FlightObject = [:]
        o["o"] = row(slots.first)
        o["s"] = row(slots.dropFirst().first)
        guard !o.isEmpty else { return nil }
        o["r"] = .string(request)
        return .object(o)
    }
}
