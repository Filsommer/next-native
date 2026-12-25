// asChild over server children: Radix's Slot (shadcn's `<Button asChild><Link/></Button>`), Ark UI's `asChild`, Base
// UI's `render`, Headless UI's `as={Fragment}` clone their props onto their only child. When that child is server
// children, the clone is the JS `nn-slot` that shows them (js/NNIslandScreen), so the props would stay on a wrapper
// without a box. The slot lends them to the one element its holder shows, merged as React's cloneElement + Radix's
// mergeProps do: the child's props win, except className (the slot's, then the child's) and style (the slot's object
// under the child's). Handlers stay on the slot: a tap on the child bubbles to it. Swift twin: Model/NNSlotProps.swift;
// vectors: src/compiler/test-fixtures/slot-props.json (ios/Tests/DOM, android/tests SlotPropsTests).
package dev.nextnative.model

object NNSlotProps {
    /** A slot prop the child takes: not the slot's own (`slot`, its handlers `$events`, other `$` keys). The part markers
     *  (`$nnTrigger`, `$nnPart`…: what the element is to an overlay or a menu) go with the clone, so a popover
     *  anchors to the server element (slot-child-refs). */
    fun lendable(key: String): Boolean = key != "slot" && (!key.startsWith("$") || (key.startsWith("\$nn") && key != "\$nnDebug"))

    /** cloneElement(child, mergeProps(slot, child.props)): the child's keys in their order, then the slot's others. */
    fun merge(slot: Map<String, NNValue>, child: Map<String, NNValue>): Map<String, NNValue> {
        val out = LinkedHashMap(child)
        if (child.containsKey("className")) {
            out["className"] = NNValue.Str(listOfNotNull(slot["className"]?.string, child["className"]?.string).filter { it.isNotEmpty() }.joinToString(" "))
        }
        if (child.containsKey("style")) { // {...slot.style, ...child.style}: a value that is not an object adds nothing
            val s = LinkedHashMap(slot["style"]?.obj ?: emptyMap())
            child["style"]?.obj?.let { s.putAll(it) }
            out["style"] = NNValue.Obj(s)
        }
        for ((k, v) in slot) if (!out.containsKey(k)) out[k] = v
        return out
    }
}
