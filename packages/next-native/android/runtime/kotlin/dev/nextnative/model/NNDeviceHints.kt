// Device hints shared by CSS, the islands and first-party requests. The current window can stop spanning
// the fold (split screen, cover display), so losing the feature only clears posture.
package dev.nextnative.model

internal data class NNDeviceHints(val kind: String, val posture: String? = null) {
    val fields: Map<String, String> = buildMap {
        put("kind", kind)
        if (posture != null) put("posture", posture)
    }

    fun withFold(halfOpened: Boolean?): NNDeviceHints = when (halfOpened) {
        true -> NNDeviceHints("foldable", "partially-open")
        false -> NNDeviceHints("foldable", "open")
        null -> copy(posture = null)
    }

    companion object {
        fun launch(smallestWidthDp: Int, hinge: Boolean) = NNDeviceHints(when {
            hinge -> "foldable"
            smallestWidthDp >= 600 -> "tablet"
            else -> "phone"
        })
    }
}
