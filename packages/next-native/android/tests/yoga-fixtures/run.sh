#!/bin/bash
# Yoga's Chrome-laid-out fixtures (gentest/fixtures of Yoga 3.2.1: 494 plain-CSS fixtures without text, 1,885 boxes)
# through both runtimes' NNDocument (their own config, NNYoga adjustments, NNDocument passes, 2x pixel grid):
#   Kotlin: android/runtime/kotlin + YogaFixtures.kt on the host JVM, android.jar on the class path, Yoga through
#           runtime/jni built for the host (hostlib.sh): no emulator;
#   Swift:  Runtime + ios/Tests/YogaFixtures/main.swift as a Mac Catalyst binary (ios/Tests/YogaFixtures/run.sh): no
#           simulator.
# The two dumps must be byte-identical (minus twin.txt's listed lines), and each must differ from Chrome's boxes
# (chrome.json, chrome-oracle.mjs's numbers for these fixtures) exactly as expected.txt says (compare.py).
# Usage: run.sh [--update | --jar]   (--update rewrites expected.txt, only when the twins agree but for twin.txt's fixtures;
#   --jar only compiles the Kotlin jar and prints "<jar>:<kotlin-stdlib>", for views.sh)
#   NN_YOGA_FIXTURES_OUT  output directory ($TMPDIR/nn-yoga-fixtures)   NN_YOGA_TESTS_CACHE  the Yoga download
# Also android/tests/host-dom's checks (OverlayPresses.kt, A11yPassFix.kt, DetailsContentOwner.kt, IslandSchemeFix.kt,
# ScriptedClick.kt, ColorInput.kt, DocumentQuery.kt, JniGuards.kt, PayloadDamage.kt, OutsideTrack7And10.kt, NestedPress.kt, ShimLabels.kt, PressRestyleScope.kt, KeyedReorder.kt, ReorderInvalidation.kt, VirtualRowStructural.kt, RestyleAfterMove.kt, PressFlushPending.kt, TablePlacementShare.kt, SystemDark.kt, ShopDark.kt, DarkBits.kt, TransformBoxInvalid.kt, LightDarkRegistered.kt, ApsFix.kt, TreePatchRendered.kt, WebIslandFill.kt, SheetRelink.kt, ParkedRootRestyle.kt, UndecoratedColorChange.kt, VarOnlyRestyle.kt, TapPress.kt, AbsentIslandTab.kt, IslandAwayInDocument.kt, WebIslandRenderError.kt, WebIslandOutsidePress.kt,
# FlexGrownInputFix.kt, GradientTransitions.kt, SVGDashTracks.kt, A11yLeftovers.kt, PersistentSheetA11y.kt, AbsImgPercent.kt, AspectAbsChildren.kt, VirtualOnDemand.kt, DragTouches.kt, ServerFieldsInIsland.kt, ServerHtmlInIsland.kt, ChatbotTemplateCompat.kt, ServerChildrenSlots.kt, InnerHtml.kt, GridCalcPadding.kt, PaintTickFlushes.kt, Ext4Sizing.kt, LaunchSnapshot.kt, LaunchSnapshotParked.kt, IslandPairing.kt, BodyPortalRerender.kt, RootTheme.kt, GridPercentHeight.kt, GridPercentLimits.kt, SheetFixedOnce.kt, SheetLeavesWithPage.kt, AdoptedPrefetch.kt, PageFits.kt, PageBands.kt, KeyScrollBy.kt, TabBarHook.kt, SlotActiveElement.kt, SheetInsets.kt, SubgridMargins.kt, HiddenGeometry.kt, XplatSecurity.kt, IslandRootHas.kt, WrapBasis.kt, ToastFit.kt), compiled into the same jar.
# Not here (the JVM has no android.graphics text): the 11 fixtures with text, which the Catalyst probe of
# (catalyst-spec.sh) lays out on iOS..
set -euo pipefail
source "$(cd "$(dirname "$0")/.." && pwd)/lib.sh" # nn_find_kotlinc, nn_memory_guard (it sets here / out: set again below)
here="$(cd "$(dirname "$0")" && pwd)"
pkg="$(cd "$here/../../.." && pwd)"
update=0
[ "${1:-}" = "--update" ] && update=1
only_jar=0
[ "${1:-}" = "--jar" ] && only_jar=1
out="${NN_YOGA_FIXTURES_OUT:-${TMPDIR:-/tmp}/nn-yoga-fixtures}"
cache="${NN_YOGA_TESTS_CACHE:-$HOME/.cache/next-native/yoga-upstream-tests}"
mkdir -p "$out" "$cache/dl"
t0=$SECONDS

if [ "$only_jar" = 0 ]; then
# the fixtures (YogaUpstream/run.sh's pinned download, shared)
yfile="$cache/dl/yoga-3.2.1.tar.gz" ysum=86b399ac31fd820d8ffa823c3fae31bb690b6fc45301b2a8a966c09b5a088b55
if [ ! -f "$yfile" ] || [ "$(shasum -a 256 "$yfile" | cut -d' ' -f1)" != "$ysum" ]; then
  curl -sSfL --retry 2 -o "$yfile.part" https://github.com/facebook/yoga/archive/refs/tags/v3.2.1.tar.gz || { echo "yoga-fixtures: cannot download Yoga 3.2.1" >&2; exit 2; }
  [ "$(shasum -a 256 "$yfile.part" | cut -d' ' -f1)" = "$ysum" ] || { echo "yoga-fixtures: sha256 mismatch" >&2; rm -f "$yfile.part"; exit 2; }
  mv "$yfile.part" "$yfile"; rm -rf "$cache/src/yoga-3.2.1"
fi
[ -d "$cache/src/yoga-3.2.1" ] || { mkdir -p "$cache/src" && tar -xzf "$yfile" -C "$cache/src"; }
python3 -I "$here/spec.py" "$cache/src/yoga-3.2.1" "$out/spec" / --no-text > /dev/null

# Swift (in the background, beside kotlinc): the Catalyst binary prints the screen scale the Kotlin run takes (Yoga's
# pixel grid; expected.txt: 2x)
swift="$out/swift.txt" scale=2 swift_pid=""
if command -v xcrun >/dev/null 2>&1 && xcrun -f swiftc >/dev/null 2>&1; then
  "$pkg/ios/Tests/YogaFixtures/run.sh" "$out/swift" "$out/spec/spec.json" "$swift" > "$out/swift.log" 2>&1 &
  swift_pid=$!
  trap 'pkill -P "$swift_pid" 2>/dev/null; kill "$swift_pid" 2>/dev/null; true' EXIT # (an exit before the wait below)
else
  echo "swiftc not found: the Kotlin dump against expected.txt only"; swift=-
fi
fi # only_jar

# Kotlin on the host JVM (the jar cached by the sources' hash)
sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
android_jar="$(ls "$sdk"/platforms/android-*/android.jar | sort -V | tail -1)"
kotlinc="$(nn_find_kotlinc)"; stdlib="$(cd "$(dirname "$kotlinc")/../lib" && pwd)/kotlin-stdlib.jar"
sources="$(find "$pkg/android/runtime/kotlin" "$here" "$here/../host-dom" "$here/../views" -name '*.kt' | LC_ALL=C sort)" # host-dom: below; views: views.sh's
jar="$out/yoga-fixtures-$( (echo "$kotlinc"; for f in $sources; do shasum "$f"; done) | shasum | cut -c1-12).jar"
if [ ! -f "$jar" ]; then
  nn_memory_guard
  k0=$SECONDS
  # shellcheck disable=SC2086
  if ! "$kotlinc" -J-Xmx3g $sources -cp "$android_jar:$stdlib" -d "$jar.tmp.jar" -jvm-target 17 -no-reflect -nowarn > "$out/kotlinc.log" 2>&1; then
    echo "yoga-fixtures: kotlinc failed ($out/kotlinc.log):" >&2; grep -E 'error' "$out/kotlinc.log" | head -20 >&2; exit 1
  fi
  mv "$jar.tmp.jar" "$jar"
  find "$out" -maxdepth 1 -name 'yoga-fixtures-*.jar' ! -name "$(basename "$jar")" -delete
  echo "kotlinc: $((SECONDS - k0)) s"
fi
if [ "$only_jar" = 1 ]; then echo "$jar:$stdlib"; exit 0; fi
lib="$("$here/hostlib.sh" "$out/hostlib")"
mkdir -p "$out/lib"; ln -sf "$lib" "$out/lib/libnn.${lib##*.}"

if [ -n "$swift_pid" ]; then
  wait "$swift_pid" || { trap - EXIT; cat "$out/swift.log"; echo "yoga-fixtures: FAIL: the Swift run failed"; exit 1; }
  trap - EXIT
  cat "$out/swift.log"; scale="$(awk '/^SCALE/ {print $2}' "$out/swift.log")"
fi
java -Xss16m -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" YogaFixturesKt "$out/spec/spec.json" "$scale" "$out/kotlin.txt"
# Table tags and colspan need their own input (Yoga's gentest format only has divs).
python3 -I "$here/fixed-columns.py" > "$out/fixed-columns.json"
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" YogaFixturesKt "$out/fixed-columns.json" "$scale" "$out/fixed-kotlin.txt"
fixed=("$out/fixed-kotlin.txt")
if [ "$swift" != - ]; then
  "$pkg/ios/Tests/YogaFixtures/run.sh" "$out/swift" "$out/fixed-columns.json" "$out/fixed-swift.txt"
  fixed+=("$out/fixed-swift.txt")
fi
python3 -I "$here/fixed-columns.py" "${fixed[@]}"

status=0 twins=-
# android/tests/host-dom: NNDocument checks on the host JVM, in this jar (OverlayPresses.kt: outside presses and Escape on
# overlays, the twin of ios/Tests/DOM's tpcr-overlays block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" OverlayPressesKt || status=1
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" AttributeInvalidationKt || status=1
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" SelectorInvalidationKt "$pkg/ios/Tests/DOM/selector-invalidation.tsv" || status=1
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" OverlayRolePaintKt || status=1
# A11yPassFix.kt: nameless radios in no group, a wrapping label names its first labelable descendant (the twin of the
# DOM suite's a11y-pass-fix block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" A11yPassFixKt || status=1
# AriaModalFocus.kt: an aria-modal dialog is modal only while focus is in it (the DOM suite's juno-a11y-audit block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" AriaModalFocusKt || status=1
# ShimLabels.kt: a Base UI Checkbox / Switch / Radio shim root named by its label, the label not read again (the DOM
# suite's halo-a11y block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" ShimLabelsKt || status=1
# A11yLeftovers.kt: the navigation rail's items in the Tab order, aria-busy holds a live region's changes
# (the DOM suite's a11y-leftovers block for aria-busy)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" A11yLeftoversKt || status=1
# TabBarHook.kt: the app's own code on the tab bar (modules/NNTabBarCustomizing), nn-core's half
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" TabBarHookKt || status=1
# SlotActiveElement.kt: document.activeElement of an island's element shown in a server-children slot is itself
# (ui-sdk-real-core: UI SDK's popover closed on the tap that opened it)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" SlotActiveElementKt || status=1
# SheetFixedOnce.kt: a sheet's fixed boxes are collected once when its content is laid out again in one flush
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" SheetFixedOnceKt || status=1
# SheetLeavesWithPage.kt: a navigation that parks or frees the page takes its sheets and dialogs with it (the
# android-sheet-survives-navigation fix: an open Drawer's sheet stayed over the next page)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" SheetLeavesWithPageKt || status=1
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" ParkedDialogKt "$pkg/ios/Tests/Style/fixtures" || status=1
# PageFits.kt: min-h-dvh with safe-area padding is exactly the screen (the DOM suite's page-fits-no-scroll block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" PageFitsKt || status=1
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" CenteredPageKt || status=1
# PageBands.kt: the page's edge in the bars' bands, pages that end in the navigation bar's band alone
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" PageBandsKt || status=1
# css-anchor-positioning: anchor() / anchor-size(), position-area, anchor-center, the try options, anchored queries, position-visibility, anchor-scope, implicit anchors
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" AnchorsKt || status=1
# KeyScrollBy.kt: an arrow or page key's scroll has a direction, Home / End go to a place (transitions-gaps fix)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" KeyScrollByKt || status=1
# FragmentSafeArea.kt: a fragment's target lands below the status bar of a viewport-fit=cover page (scroll-padding-top
# `auto` is the top safe area; the DOM suite's fragment-safe-area block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" FragmentSafeAreaKt || status=1
# SheetInsets.kt: what a sheet adds around its content (the DOM suite's halo-sheet-spacing block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" SheetInsetsKt || status=1
# PersistentSheetA11y.kt: an open modal={false} sheet is in the accessibility tree after the page, before the tab bar
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" PersistentSheetA11yKt || status=1
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" DetailsContentOwnerKt || status=1 # a details' body in its ::details-content box
# TreePatchRendered.kt: a re-render patches what the server changed only (an opened details stays; the twin of the DOM
# suite's tpcr-ios-rerender-keeps-elements block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" TreePatchRenderedKt || status=1
# IslandSchemeFix.kt: the color-scheme meta reaches a web island only for a `normal` root (the twin of the DOM suite's
# nda-color-scheme-icons-fix block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" IslandSchemeFixKt || status=1
# ScriptedClick.kt: JS's el.click() (NNDocument.click scripted; the twin of the DOM suite's juno-gap-file-input-click block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" ScriptedClickKt || status=1
# ColorInput.kt: <input type=color> (forms/NNControl COLOR): sanitization, Set's events, reset, entries, the dialog's requests, a11y
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" ColorInputKt || status=1
# SystemDark.kt: prefers-color-scheme follows the system with a theme class on <html> (the DOM suite's
# juno-gap-system-dark-class-vars block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" SystemDarkKt || status=1
# WebIslandFill.kt: an h-full web island in a flexed / percentage parent, absolute and in-flow content (the DOM suite's
# web-island-fill blocks)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" WebIslandFillKt || status=1
# SheetRelink.kt: a new style table (dev) builds the document's route-scoped sheets again from its payload's links (the DOM
# suite's island-page-white-flash relink block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" SheetRelinkKt "$pkg/ios/Tests/Style/fixtures" || status=1
# ParkedRootRestyle.kt: going back over another root layout's page restyles only what differs (the DOM suite's "back over
# another root layout" block, edge-logged-in-2 item 9)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" ParkedRootRestyleKt "$pkg/ios/Tests/Style/fixtures" || status=1
# VarOnlyRestyle.kt: a script's custom-property change on a box computes again only the elements that read it (the DOM
# suite's "a var-only change" block, edge-watchlist-latency)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" VarOnlyRestyleKt "$pkg/ios/Tests/Style/fixtures" || status=1
# TapPress.kt: a tap lifted before its press showed keeps the press Blink's minimum (the DOM suite's "a tap's press" check,
# edge-watchlist-latency fix)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" TapPressKt "$pkg/ios/Tests/Style/fixtures" || status=1
# UndecoratedColorChange.kt: a colour change above text without decoration lines leaves that text laid out (the DOM
# suite's block of that name, edge-backswipe-frame)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" UndecoratedColorChangeKt || status=1
# InspectRenderedBy.kt: the inspector's renderedBy says web island for a web island's <nn-web> host (the DOM suite's
# island-terminology block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" InspectRenderedByKt || status=1
# LayoutOverlap.kt: a commit starting a layout animation leaves a box already moving on its clock; settleClock moves the
# late boxes only (the DOM suite's "layout overlap" block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" LayoutOverlapKt || status=1
# LaunchSnapshot.kt: the launch snapshot's file, its match by deployment / route / island and its take, and the kept render
# laid out as the mounted one under a flush re-entered from the layout (the DOM suite's launch-numbers-first-frame(-fix) blocks)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" LaunchSnapshotKt || status=1
# LaunchSnapshotParked.kt: the launch screen parked (another tab, under a pushed page) keeps no render: the file goes
# (the fix round)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" LaunchSnapshotParkedKt || status=1
# IslandPairing.kt: a re-render pairs islands by module, export and the keys on and around them
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" IslandPairingKt || status=1
# BodyPortalRerender.kt: content portalled into document.body survives a re-render and a patch
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" BodyPortalRerenderKt || status=1
# RootTheme.kt: what scripts put on <html> is kept for the next launch's first frame (js/NNRootTheme)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" RootThemeKt || status=1
# AdoptedPrefetch.kt: a baked page stands for a link's prefetch only on the deployment that built it
# (iOS: NNPrefetcher.run's embeddedKey)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" AdoptedPrefetchKt || status=1
# FixedUnderAbsolute.kt: an absolute box with a z-index above a fixed box's of a full-screen route is in the top layer over it (Halo's welcome cards)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" FixedUnderAbsoluteKt || status=1
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" ClipOrderKt || status=1
# TimelineScope.kt: a named scroll timeline through timeline-scope (the DOM suite's TLS block, top-edge-fade-at-rest fix)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" TimelineScopeKt || status=1
# BoxRegistryRelease.kt: a removed subtree's boxes, anonymous ones too, leave the Yoga registry
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" BoxRegistryReleaseKt || status=1
# JniGuards.kt: runtime/jni refuses a null / short array or a bad count with an IllegalArgumentException, no native crash;
# a throwing measure lays out at 0 x 0
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" JniGuardsKt || status=1
# PayloadDamage.kt: a damaged .rscz block reads as a payload cut short (the bytes before it), never invented zeros or a
# DataFormatException
java -cp "$jar:$stdlib:$android_jar" PayloadDamageKt || status=1
# outside tracks 7 / 10 (contrarian-review-merge-2 sec): spans, border-image tiles, grid spans past Int, a route sheet's field, IME composition
java -Xmx512m -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" OutsideTrack7And10Kt || status=1
# AbsentIslandTab.kt: an island with nothing in flow is a Tab stop while its portals draw (the DOM suite's vela-copy-a11y block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" AbsentIslandTabKt || status=1
# IslandAwayInDocument.kt: an island its own page hides (display: none, visibility: hidden) stays in the document, a parked
# segment's leaves it (the release away decides by it: the DOM suite's "juno-map-memory fix" block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" IslandAwayInDocumentKt || status=1
# WebIslandRenderError.kt: a web island's render error takes the error.tsx above it, else global-error.js; notFound() its
# fallback, a redirect() nothing, an island the first swap removed nothing more (the twin of ios/Tests/DOM's island-error-boundary block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" WebIslandRenderErrorKt || status=1
# WebIslandOutsidePress.kt: a touch on a web island closes native's open inline popover (edge-logged-in-2; the DOM
# suite's edge-logged-in-2 block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" WebIslandOutsidePressKt || status=1
# ShopDark.kt: the Shop's theme (its globals.css through the converter) follows the system's appearance, live (the DOM
# suite's root-media-custom-properties block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" ShopDarkKt "$pkg/ios/Tests/Style/fixtures/shop-theme.json" || status=1
# DarkBits.kt: prefers-color-scheme utilities read the system, theme-class ones <html>, the vars both (darkSystem +
# lightRoot; the DOM suite's dark-scheme-bits-split block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" DarkBitsKt "$pkg/ios/Tests/Style/fixtures" || status=1
# TransformBoxInvalid.kt: transform-box padding-box (invalid) keeps the border box (the twin of the DOM suite's wep: check)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" TransformBoxInvalidKt || status=1
# W4pTwin.kt: a display: contents / none body gives the canvas no background, quotes marks as written, overflow-clip-margin
# radii past the padding box as a spread (the twin of the DOM suite's w4p: block; wpt-ext4-paint-overflow)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" W4pTwinKt || status=1
# W4tTwin.kt: text-transform words and Final_Sigma (wpt-ext4-text)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" W4tTwinKt || status=1
# LightDarkRegistered.kt: a registered var set to lowered light-dark() in a table with both schemes, and a registered
# value invalid for its syntax is unset (the DOM suite's light-dark-registered-property block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" LightDarkRegisteredKt "$pkg/ios/Tests/Style/fixtures" || status=1
# FlexSizing.kt: ratio items in flex / grid, ratio keyword sizes, unshrinkable bases, min-height: min-content, a table
# column item's width, 33.3333 % floats (the twin of the DOM suite's wpt-ext3-flex-sizing block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" FlexSizingKt || status=1
# WrapBasis.kt: a wrapping row's single flexible item keeps its basis for line breaking (the DOM suite's
# ui-sdk-shim-visual-parity (2) block: UI SDK's toast title under its icons)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" WrapBasisKt || status=1
# ToastFit.kt: a `fit` toast viewport (the UI SDK shim's list) lays its cards out at the widest card's max-content
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" ToastFitKt || status=1
# Ext4Sizing.kt: grid `normal` pictures, a stretched picture in a %-height row, a picture's minimum through min/max-height,
# flex-shrink sums below 1, an ungrowable basis in a content-sized row, svg without a ratio, ratio chains, align-self:
# normal (the twin of the DOM suite's wpt-ext4-sizing block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" Ext4SizingKt || status=1
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" ApsFixKt || status=1 # gridcell / treegrid, set items in groups, tfoot last, no empty grid
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" ToastBesideModalKt || status=1 # a toast beside an open modal dialog is in the tree
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" AbsImgPercentKt || status=1 # an absolute w-full image in an inset-0 layer of a flex container that does not stretch (Vela)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" AspectAbsChildrenKt || status=1 # a rule matching no row opted no container into a virtual list (Edge's investor cards)
# VirtualOnDemand.kt: a virtual list's row JS asks about is built, the rows above it measured (geometry, scrollIntoView, a
# fragment to a server row, a scroll to a position, an observer's band): the DOM suite's virtual-lists-on-demand block
java -Xss16m -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" VirtualOnDemandKt || status=1
# ScrollStructure.kt: box reuse and invalidation across the automatic threshold in nested lists and tables.
java -Xss16m -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" ScrollStructureKt || status=1
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" DocumentQueryKt || status=1 # document.querySelector beyond #id: NNFormsBridge.queryRows
# FlexGrownInputFix.kt: a flex-1 px-sized img without attributes reads its header, a canvas keeps its height, an absolute
# flex-1 child its own (the twin of the DOM suite's flex-grown-input-height-fix block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" FlexGrownInputFixKt || status=1
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" TableCellPercent || status=1 # percentage heights in table cells, percentage rows (the DOM suite's tcph block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" TableBorderModelKt || status=1 # collapsed and separate borders at the same cell width
# GradientTransitions.kt: registered custom properties' transitions (Tailwind 4's gradient stops; the DOM suite's gt: block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" GradientTransitionsKt || status=1
# SVGDashTracks.kt: stroke-dashoffset hand-over at the shape's own value, a group's animation frame by frame (the DOM
# suite's svg-stroke-animation block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" SVGDashTracksKt || status=1
# PaintTickFlushes.kt: a per-frame paint animation costs one flush a frame, not flushes back to back (the DOM suite's
# paint-tick-flush-loop block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" PaintTickFlushesKt || status=1
# IdlePerfAnimations.kt & GridDirtyPerf.kt: paused/offscreen/stepped animations + SVG-only flush + grid dirtying (neon-native-perf)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" IdlePerfAnimationsKt || status=1
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" GridDirtyPerfKt || status=1
# WebParityGaps.kt: device-pixel border widths, a percentage flex basis in an auto-height column (the DOM suite's
# juno-web-parity-gaps block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" WebParityGapsKt || status=1
# NestedPress.kt: a button in a link card leaves the link its default; a clickable card's inner buttons are their own
# accessibility nodes (the twin of the DOM suite's nested-press-propagation block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" NestedPressKt || status=1
# DragTouches.kt: Motion's drag on main: a release done at once ends then settles, a yield after its settle (the twin of
# the DOM suite's motion drag block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" DragTouchesKt || status=1
# PressRestyleScope.kt: a press restyles what :hover / :active can change, not the document for a class on <html> (the
# twin of the DOM suite's press-restyle-scope block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" PressRestyleScopeKt || status=1
# KeyedReorder.kt: a keyed move, insert or removal re-matches the structural pseudo-classes of the rows and of their
# descendants through the row (`[li:last-child_&]:`; the twin of the DOM suite's keyed-reorder-last-child block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" KeyedReorderKt || status=1
# ReorderInvalidation.kt: keyed moves, inserts and removals with :only-child, -of-type, :nth-child(… of S), `+` / `~` and a
# sibling :has() over an attribute changed in the same batch, positional descendants and an inherited colour (the twin of
# the DOM suite's reorder-invalidation block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" ReorderInvalidationKt || status=1
# VirtualRowStructural.kt: a virtual list's row built on a scroll before the flush an insert into it queued matches its
# current structure (the structural siblings are marked once per flush on Android), and dispose() leaves none pending
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" VirtualRowStructuralKt || status=1
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" ScrollWindowKt || status=1
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" SyncInvalidationKt || status=1
# NestedVirtualList.kt: a virtual list's row holding a virtual list builds on a scroll (edge-island-ref-props-fix: CME)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" NestedVirtualListKt || status=1
# IslandRootHas.kt: a web island sends what `html:has(…)` rules find in the app's document (racketshop-followups 3)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" IslandRootHasKt || status=1
# RestyleAfterMove.kt: a container gained, lost, renamed or resized restyles its deep dependents, a card moved between
# containers, and a move to another parent re-matches the old parent's structural pseudos and :has() (the twin of the DOM
# suite's restyle-after-move block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" RestyleAfterMoveKt || status=1
# ClientListLinkScan.kt: the link scan walks a virtual list's built rows only (the DOM suite's ios-client-list-scroll block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" ClientListLinkScanKt || status=1
# PressFlushPending.kt: a press or hover restyling nothing still lays out what waits for a flush, and each press that
# restyles an ancestor's descendant, a later sibling, a transition, a blur or a :has(:active) shows (the twin of the DOM
# suite's press-flush-pending block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" PressFlushPendingKt || status=1
# TablePlacementShare.kt: a table's cells share one Placement (NNTable); a cell beside a <button> cell keeps its content at
# its top through relayouts (a sync writing into that shared object centred it: contrarian-review-merge-2/dom)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" TablePlacementShareKt || status=1
# ServerFieldsInIsland.kt: a server field in a client Providers' children keeps text, focus and caret through a re-render
# (the twin of the DOM suite's fgfdl fix 2 block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" ServerFieldsInIslandKt || status=1
# ServerHtmlInIsland.kt: server html in a web island's server children crosses without the nodes parsed from it (React
# #60; the twin of the DOM suite's island-server-html block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" ServerHtmlInIslandKt || status=1
# ChatbotTemplateCompat.kt: a host element in a client component's prop crosses as the element (Base UI's render={<a />});
# the table's unknown classes leave out markers; a page field's center-if-needed scroll (the twin of the DOM suite's
# chatbot-template-compat blocks)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" ChatbotTemplateCompatKt || status=1
# ServerChildrenSlots.kt: a client component's server children are a slot per React child (Children.toArray sees each;
# the twin of the DOM suite's server-children-slots block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" ServerChildrenSlotsKt || status=1
# InnerHtml.kt: innerHTML / outerHTML read serialize the native tree as Chrome does after React DOM rendered the same props
# (the twin of the DOM suite's inner-html-getter block; test-fixtures/inner-html-chrome.json)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" InnerHtmlKt "$pkg/src/compiler/test-fixtures/inner-html-chrome.json" || status=1
# GridCalcPadding.kt: a grid item's calc(% + px) padding in content-sized columns, the same at every layout (the twin of
# the DOM suite's "grid item calc() padding, content-sized column" block; wpt-ext3-floats-grid fix R1)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" GridCalcPaddingKt || status=1
# NestedCalcInset.kt: a calc() top in a box whose own height is a calc() (chartlib-native)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" NestedCalcInsetKt || status=1
# GridPercentHeight.kt: a grid item's percentage height against its grid area in a stretched / flexed / auto-height grid, a
# content-box item pinned at its area's width (the twin of the DOM suite's grid-percent-height block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" GridPercentHeightKt || status=1
# GridPercentLimits.kt: a grid item's percentage min-/max-height against its grid area at placement, a plain percentage
# beside a calc() one kept (the twin of the DOM suite's "grid-percent-height fix" block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" GridPercentLimitsKt || status=1
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" GridAspectColumnsKt || status=1
# SubgridMargins.kt: a column subgrid's own margins at its edge tracks (Grid 2 §9), the twin of the DOM suite's
# `e4s2 subgrid margins` block.
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" SubgridMarginsKt || status=1
# OfflineDocsAndStatusBar.kt: in-app dark mode status bar color-scheme resolution and bundled public/ document paths
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" OfflineDocsAndStatusBarKt || status=1
# HiddenGeometry.kt: geometry under display: none is zeros (the DOM suite's react-use-measure-shim block)
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" HiddenGeometryKt || status=1
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" ReadThenScrollKt || status=1
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" TouchCommitKt || status=1
java -Djava.library.path="$out/lib" -cp "$jar:$stdlib:$android_jar" NeonPerfHuntFixesKt || status=1
# XplatSecurity.kt: a web island page's native modules (web.native) and the auth panel's callbacks (antigravity-security xplat)
java -cp "$jar:$stdlib:$android_jar" XplatSecurityKt || status=1
if [ "$swift" = - ]; then :
elif cmp -s "$out/swift.txt" "$out/kotlin.txt"; then
  twins="Swift == Kotlin"
  echo "identical: Swift and Kotlin dumps ($(wc -l < "$out/kotlin.txt" | tr -d ' ') lines)"
else
  # listed twin differences (twin.txt: "<case>" per line, # comments): their lines are left out of the byte compare
  { grep -v '^#' "$here/twin.txt" || true; } | awk 'NF {print $1}' > "$out/twin.list"
  filter() { awk -v list="$out/twin.list" 'BEGIN {while ((getline l < list) > 0) t[l]} {split($2, a, "~"); k = a[1]; sub(/^W/, "", k); if (!(k in t)) print}' "$1"; }
  filter "$out/swift.txt" > "$out/swift.cmp"; filter "$out/kotlin.txt" > "$out/kotlin.cmp"
  if cmp -s "$out/swift.cmp" "$out/kotlin.cmp"; then
    echo "identical but for twin.txt's fixtures: Swift and Kotlin dumps"
    twins="Swift == Kotlin but for twin.txt's $(wc -l < "$out/twin.list" | tr -d ' ')"
  else
    status=1
    echo "DIFFERENT: Swift vs Kotlin dumps (a twin bug: fix it, or list the fixture in twin.txt), first lines:"
    diff "$out/swift.cmp" "$out/kotlin.cmp" | head -20 || true
  fi
  for c in $(cat "$out/twin.list"); do
    grep -q "~" <(grep " $c~" "$out/swift.txt" | sort | diff - <(grep " $c~" "$out/kotlin.txt" | sort) | grep '^[<>]') \
      || { status=1; echo "twin.txt lists $c but the twins agree on it now: drop the line"; }
  done
fi
echo "== vs Chrome"
if [ "$update" = 1 ]; then
  [ "$status" = 0 ] || { echo "not updating expected.txt: the twins differ" >&2; exit 1; }
  [ "$swift" != - ] || { echo "--update needs the Swift dump" >&2; exit 2; }
  python3 -I "$here/compare.py" "$swift" "$out/kotlin.txt" "$here/chrome.json" "$here/expected.txt" --update
else
  python3 -I "$here/compare.py" "$swift" "$out/kotlin.txt" "$here/chrome.json" "$here/expected.txt" | tee "$out/compare.log"
  [ "${PIPESTATUS[0]}" = 0 ] || status=1
fi
off="$(awk '/^kotlin vs Chrome/ {print $8 "/" $4}' "$out/compare.log" 2>/dev/null)"
echo "yoga-fixtures: $([ "$status" = 0 ] && echo pass || echo FAIL): $twins; Chrome: ${off:-?} fixtures off (expected.txt: $([ "$status" = 0 ] && echo as listed || echo see above)); $((SECONDS - t0)) s"
exit "$status"
