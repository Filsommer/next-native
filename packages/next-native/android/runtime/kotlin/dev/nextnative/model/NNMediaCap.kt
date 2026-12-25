// The decoder cap's choices (render/NNMedia; iOS's twin: NNMedia.evictOne / rebalance), by each element's distance from
// the viewport in screens (0 on it, n within n screens, 3 beyond). Pure: tests/kotlin/MediaCapTests.kt. Any thread.
package dev.nextnative.model

object NNMediaCap {
    /** The farthest screens a load may take a player at: its own (a suspended one made again: one farther), so a feed's
     *  preloaded next clip is not taken for the one after it (reels-clone). */
    fun floor(screens: Int, suspended: Boolean): Int = if (suspended) screens + 1 else screens

    /** A suspended video (the cap took its player; its still shows the frame) back within a screen gets a player
     *  again only when the page preloads it (`preload="auto"`, or `""`: a feed's clip behind or ahead), and then only
     *  a free one or a farther one's, never past the cap. reels-clone skeptic: 8 paused videos scrolled across at a cap
     *  of 2 made 22 players and held 3. iOS's twin: NNMedia.viewportCheck. */
    fun regains(screens: Int, preload: String?): Boolean = screens <= 1 && (preload == "auto" || preload == "")

    /** Back to the cap (after a load past it, or playback): only the farthest paused ones' distance may go, once one of
     *  them can (a far load still running goes when it has its frame, not a nearer player that has one now). */
    fun trimFloor(pausedScreens: List<Int>): Int = pausedScreens.maxOrNull() ?: 0

    /** Among the evictable ones, the one that gives its player up: the farthest from the viewport at or past `floor`,
     *  then the least recently used; null when none is far enough (the load runs past the cap or waits). */
    fun <T> pick(evictable: List<T>, floor: Int, screens: (T) -> Int, lastUse: (T) -> Long): T? =
        evictable.filter { screens(it) >= floor }.minWithOrNull(compareBy<T>({ -screens(it) }, { lastUse(it) }))
}
