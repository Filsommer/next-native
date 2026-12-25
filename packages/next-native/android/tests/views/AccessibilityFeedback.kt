// NN_VIEWS=AccessibilityFeedback bash android/tests/views.sh -s <locked emulator>
import android.os.Build
import android.os.Looper
import android.view.View.MeasureSpec
import android.view.accessibility.AccessibilityNodeInfo.CollectionInfo
import android.widget.FrameLayout
import android.widget.ListView
import dev.nextnative.app.NNAccessibilityProvider
import dev.nextnative.dom.NNAXNode
import dev.nextnative.dom.NNElement
import dev.nextnative.render.NNControlView
import dev.nextnative.render.NNEditText

fun main() {
    Looper.prepareMainLooper()
    val context = testControlContext()
    val owner = NNControlView(context, 1f)
    val parent = FrameLayout(context)
    attachTestRoot(context, parent)
    parent.layout(0, 0, 400, 512)
    if (Build.VERSION.SDK_INT >= 36) {
        val edit = NNEditText(context, owner)
        parent.addView(edit)
        for (required in listOf(true, false)) {
            edit.accessibilityRequired = required
            check(edit.createAccessibilityNodeInfo().isFieldRequired == required)
        }
    }

    val choices = owner.choiceAdapter(context, android.R.layout.select_dialog_singlechoice,
        arrayOf("Free", "Enterprise"), booleanArrayOf(true, false))
    check(!choices.areAllItemsEnabled() && !choices.isEnabled(1))
    val disabled = choices.getView(1, null, parent)
    parent.addView(disabled)
    check(!disabled.isEnabled && !disabled.createAccessibilityNodeInfo().isEnabled)
    val reused = choices.getView(0, disabled, parent)
    check(reused === disabled && reused.isEnabled && reused.createAccessibilityNodeInfo().isEnabled)

    // app_process has no app identity for the content capture DeviceConfig query.
    android.widget.AbsListView::class.java.declaredFields.firstOrNull { it.name == "sDeviceConfigChangeListener" }?.apply {
        isAccessible = true
        set(null, java.lang.reflect.Proxy.newProxyInstance(type.classLoader, arrayOf(type)) { _, _, _ -> null })
    }
    val list = ListView(context)
    parent.addView(list)
    list.choiceMode = ListView.CHOICE_MODE_SINGLE
    list.adapter = owner.choiceAdapter(context, android.R.layout.select_dialog_singlechoice,
        arrayOf("Free", "Pro", "Team", "Enterprise"), booleanArrayOf(true, true, true, false))
    owner.describeChoices(list)
    list.setItemChecked(1, true)
    val size = MeasureSpec.makeMeasureSpec(1200, MeasureSpec.EXACTLY)
    list.measure(size, size)
    list.layout(0, 0, 1200, 1200)
    val collection = list.createAccessibilityNodeInfo().collectionInfo
    check(collection?.rowCount == 4 && collection.columnCount == 1) {
        "Expected four option positions, got ${collection?.rowCount} × ${collection?.columnCount}"
    }
    check(collection.selectionMode == CollectionInfo.SELECTION_MODE_SINGLE)
    if (Build.VERSION.SDK_INT >= 35) check(collection.itemCount == 4)
    check(list.childCount == 4 && list.checkedItemPosition == 1)
    for (i in 0 until list.childCount) {
        val row = list.getChildAt(i)
        val info = row.createAccessibilityNodeInfo()
        // ListView attaches its item delegate only when an accessibility service is running.
        if (info.collectionItemInfo == null) list.onInitializeAccessibilityNodeInfoForItem(row, i, info)
        check(info.collectionItemInfo.rowIndex == i && info.collectionItemInfo.isSelected == (i == 1))
        check(info.isEnabled == (i != 3))
    }

    check(NNAccessibilityProvider.roleDescription("link") == "link")
    val input = NNElement(1, "input", emptyMap(), null)
    fun box(state: String?, element: NNElement = input) = NNAXNode("checkbox", element).also { it.checked = state }
    check(NNAccessibilityProvider.checkedChanged(box("true"), box("false")))
    check(!NNAccessibilityProvider.checkedChanged(box("true"), box("true")))
    check(!NNAccessibilityProvider.checkedChanged(box(null), box("true")))
    check(!NNAccessibilityProvider.checkedChanged(box("true"), box("false", NNElement(2, "input", emptyMap(), null))))
    println("Accessibility feedback passed (required, choice positions, disabled option recycling, link, checked changes)")
    kotlin.system.exitProcess(0)
}
