// Component overrides (SPEC §4.9), the Kotlin side: the twin of NNUIKitComponent (ios/Runtime/Overrides/NNExtensionAPI.swift).
// A class in `<name>.android.kt` beside a client component `<name>.tsx` (or .jsx/.ts/.js), a framework View implementing
// NNViewComponent with a `(Context, NNProps)` constructor, replaces that component on Android wherever the server tree
// renders it (and in a client element passed as a prop to an island, as on iOS): no JS runs for it, its children are not
// shown, its view fills the element's CSS box (render/NNOverride.kt). The build lists the classes in NNGenerated.kt
// (`overrides`: the module path -> a factory), which this file finds by name like the module table (modules/NNModule.kt).

package dev.nextnative.modules

import android.content.Context
import android.util.Log
import android.view.View
import dev.nextnative.model.NNValue

/** A View replacing a client component. Main thread. */
interface NNViewComponent {
    /** New props after a re-render of the same screen (a refresh, a Server Action's tree, a dev edit): the view stays. */
    fun update(props: NNProps) {}
}

/** The props of an overridden client component, as the server rendered them (Flight values). */
class NNProps(val raw: Map<String, NNValue>) {
    operator fun get(key: String): NNValue? = raw[key]
    fun string(key: String): String? = raw[key]?.string
    fun number(key: String): Double? = raw[key]?.number
    fun boolean(key: String): Boolean? = raw[key]?.bool
    /** A prop as a JSON value (Map / List / String / Double / Boolean / null), as module arguments arrive. */
    fun json(key: String): Any? = raw[key]?.let(::plain)

    override fun equals(other: Any?): Boolean = other is NNProps && other.raw == raw
    override fun hashCode(): Int = raw.hashCode()

    companion object {
        fun plain(v: NNValue): Any? = when (v) {
            is NNValue.Str -> v.value
            is NNValue.Number -> v.value
            is NNValue.Bool -> v.value
            is NNValue.Arr -> v.items.map(::plain)
            is NNValue.Obj -> v.members.mapValues { plain(it.value) }
            // a long list of plain data the tree keeps as its JSON text (FlightTreeBuilder.JSON_LIST_MINIMUM), as iOS
            // materializes it (NNExtensionAPI.swift)
            is NNValue.Tagged -> if (v.type == "JSON") dev.nextnative.model.NNJSON.parse(v.value) else null
            else -> null
        }
    }
}

typealias NNViewComponentFactory = (Context, NNProps) -> View

object NNOverrides {
    /** NNGenerated.kt's entries: a compile error when the class is not a View implementing NNViewComponent. */
    fun <T> component(make: (Context, NNProps) -> T): NNViewComponentFactory where T : View, T : NNViewComponent = make

    /** The app's overrides by module path (`[project]/app/x.tsx`), from the generated NNGenerated.kt when the build has one. */
    val generated: Map<String, NNViewComponentFactory> by lazy {
        try {
            val c = Class.forName("dev.nextnative.generated.NNGenerated")
            @Suppress("UNCHECKED_CAST")
            (c.getMethod("getOverrides").invoke(c.getField("INSTANCE").get(null)) as? Map<String, NNViewComponentFactory>) ?: emptyMap()
        } catch (e: ClassNotFoundException) {
            emptyMap()
        } catch (e: NoSuchMethodException) {
            emptyMap() // an NNGenerated.kt of an older CLI
        } catch (e: Throwable) {
            Log.w("next-native", "NNGenerated overrides: $e")
            emptyMap()
        }
    }
}
