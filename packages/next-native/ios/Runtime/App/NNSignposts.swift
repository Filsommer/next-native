// Points of Interest for Instruments: the main thread's own work per frame (a document flush, a virtual list building
// rows while the page scrolls), so a Time Profiler or Animation Hitches recording shows which late frames it caused.
// Release builds too: an interval costs a few nanoseconds while nothing records.

import os

enum NNSignposts {
    static let poi = OSSignposter(subsystem: "dev.nextnative", category: .pointsOfInterest)
}
