// Port of NNInstanceStyleNode in ios/Runtime/DOM/NNInlineSVG.swift (lockstep).

package dev.nextnative.dom

import dev.nextnative.style.NNElementState
import dev.nextnative.style.NNStyleNode

/** An element of a `<use>` instance as selectors see it: the instance is a shadow tree whose root has no parent and no
 *  siblings (SVG 2 §5.6.2), so `.container rect` does not match the instance of a rect inside `.container`, and
 *  `:nth-child()` counts the root alone. */
internal class NNInstanceStyleNode(val element: NNElement, val root: NNElement) : NNStyleNode {
    override val styleTag: String get() = element.styleTag
    override fun hasClass(name: String): Boolean = element.hasClass(name)
    override fun styleAttribute(name: String): String? = element.styleAttribute(name)
    override val styleState: NNElementState get() = element.styleState
    override val styleParent: NNStyleNode? get() = if (element === root) null else element.styleParentElement?.let { NNInstanceStyleNode(it, root) }
    override val styleChildren: List<NNStyleNode> get() = element.styleChildElements.map { NNInstanceStyleNode(it, root) }
    override val styleIsEmpty: Boolean get() = element.styleIsEmpty
    override val styleIdentity: Any get() = element
    override val styleDirection: String? get() = element.styleDirection
}
