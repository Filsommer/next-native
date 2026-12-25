// asChild over server children: Radix's Slot (shadcn's `<Button asChild><Link/></Button>`), Ark UI's `asChild`, Base
// UI's `render`, Headless UI's `as={Fragment}` clone their props onto their only child. When that child is server
// children, the clone is the JS `nn-slot` that shows them (JS/NNIslandScreen), so the props would stay on a wrapper
// without a box. The slot lends them to the one element its holder shows, merged as React's cloneElement + Radix's
// mergeProps do: the child's props win, except className (the slot's, then the child's) and style (the slot's object
// under the child's). Handlers stay on the slot: a tap on the child bubbles to it. Kotlin twin: model/NNSlotProps.kt;
// vectors: src/compiler/test-fixtures/slot-props.json (ios/Tests/DOM, android/tests SlotPropsTests).
struct NNSlotProps {
    /// A slot prop the child takes: not the slot's own (`slot`, its handlers `$events`, other `$` keys). The part markers
    /// (`$nnTrigger`, `$nnPart`…: what the element is to an overlay or a menu) go with the clone, so a popover
    /// anchors to the server element (slot-child-refs).
    static func lendable(_ key: String) -> Bool { key != "slot" && (!key.hasPrefix("$") || (key.hasPrefix("$nn") && key != "$nnDebug")) }

    /// cloneElement(child, mergeProps(slot, child.props)): the child's keys in their order, then the slot's others.
    static func merge(slot: NNObject, child: NNObject) -> NNObject {
        var out = child
        if child["className"] != nil {
            out["className"] = .string([slot["className"]?.string, child["className"]?.string].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " "))
        }
        if child["style"] != nil { // {...slot.style, ...child.style}: a value that is not an object adds nothing
            var s = slot["style"]?.object ?? [:]
            for (k, v) in child["style"]?.object?.entries ?? [] { s[k] = v }
            out["style"] = .object(s)
        }
        for (k, v) in slot.entries where out[k] == nil { out[k] = v }
        return out
    }
}
