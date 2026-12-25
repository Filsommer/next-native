"""compare.py <swift.txt> <kotlin.txt> <chrome.json> <expected.txt> [--update]: each runtime's boxes for Yoga's fixtures (YogaFixtures.kt /
ios/Tests/YogaFixtures/main.swift: "<tag> <case>~<node> x y w h", document CSS px) against Chrome's (chrome.json:
{"chrome": version, "layout": {test: {node: [left, top, width, height]}}}, chrome-oracle.mjs's numbers), both rounded
as gentest rounds (left / top: the rounded offset from the parent; width / height: rounded right minus rounded left).
A box is off when a value differs by more than 1 px (the runtime snaps to its pixel grid, Chrome to 1/64 px). Exact:
an own fixture's root_scroll where Chrome's root does not overflow (scrollWidth / scrollHeight == its size) must not
pass the runtime's root by any fraction (a scroll range on iOS: fixtures/NNGridScrollTest.html).

Every fixture off is one line "<tag> <test>: <node> <prop> chrome <c> runtime <r>; …" for the settled layout and for
the relayout (`again`: another width and back), prefixed "swift " / "kotlin " when only that twin has it (a fixture
of run.sh's twin.txt: the twins differ there). The lines must equal expected.txt's (minus its # comments and blank
lines): a new difference, a changed one or one that is gone fails until expected.txt says so (--update rewrites it,
keeping the comment block on top). Exit 1 on a mismatch.
"""

import json
import math
import sys


def rnd(v):  # JS Math.round (gentest), not Python's half-to-even
    return math.floor(v + 0.5)


swift_path, kotlin_path, chrome_path, expected_path = sys.argv[1:5]
update = "--update" in sys.argv[5:]
chrome = json.load(open(chrome_path))["layout"]


def off(dump_path):
    """The lines of one dump's fixtures off; (fixtures, boxes) counted for the settled layout."""
    boxes = {}  # (tag, test) -> {node: (x, y, w, h) | None}
    for line in open(dump_path):
        p = line.split()
        if len(p) < 3 or "~" not in p[1]:
            continue
        test, node = p[1].split("~")
        boxes.setdefault((p[0], test), {})[node] = None if p[2] == "none" else tuple(float(x) for x in p[2:6])
    lines, nboxes, nfix = [], 0, 0
    for (tag, test), t in boxes.items():
        c = chrome.get(test)
        if c is None:
            continue
        nfix += tag == "settled"
        bad = []
        for node, frame in t.items():
            want = c.get(node)
            if want is None:
                continue
            nboxes += tag == "settled"
            if frame is None:  # no box: Chrome's rect is 0 x 0
                if want[2] or want[3]:
                    bad.append("%s box chrome %sx%s runtime none" % (node, want[2], want[3]))
                continue
            parent = node.rsplit("_child", 1)[0] if "_child" in node else None
            x, y, w, h = frame
            # a parent without a box (display: contents): Chrome measured from the viewport's origin, where the fixture's root is
            px, py = (t[parent][0], t[parent][1]) if parent and t.get(parent) else (t["root"][0], t["root"][1]) if parent else (x, y)
            got = [rnd(x - px), rnd(y - py), rnd(x + w) - rnd(x), rnd(y + h) - rnd(y)]
            if parent is None:
                got[0] = got[1] = 0
                want = [0, 0, want[2], want[3]]
            for k, name in enumerate(("left", "top", "width", "height")):
                if abs(want[k] - got[k]) > 1:
                    bad.append("%s %s chrome %s runtime %s" % (node, name, want[k], got[k]))
        # exact, not within 1 px: where Chrome's root does not overflow (scrollWidth / scrollHeight == its size), the
        # runtime's scroll extent is the root's size; a fraction of a pixel more is a scroll range on iOS (tw-safe-alignment fix)
        s, r, cs, cr = t.get("root_scroll"), t.get("root"), c.get("root_scroll"), c.get("root")
        if s and r and cs and cr:
            for k, name in ((2, "width"), (3, "height")):
                if cs[k] == cr[k] and s[k] > r[k] + 0.0005 and not any(x.startswith("root_scroll %s " % name) for x in bad):
                    bad.append("root_scroll %s exact: chrome no overflow, runtime +%.3f" % (name, s[k] - r[k]))
        if bad:
            lines.append("%s %s: %s" % (tag, test, "; ".join(bad)))
    return lines, nfix, nboxes


kt, nfix, nboxes = off(kotlin_path)
sw = kt if swift_path == "-" else off(swift_path)[0]  # "-": no Swift dump (no swiftc): the Kotlin lines stand for both
lines = [x for x in sw if x in kt] + ["swift " + x for x in sw if x not in kt] + ["kotlin " + x for x in kt if x not in sw]
lines.sort()

head, expected = [], []
try:
    for line in open(expected_path):
        line = line.rstrip("\n")
        if line.startswith("#") or not line.strip():
            if not expected:
                head.append(line)
        elif swift_path != "-":
            expected.append(line)
        elif not line.startswith("swift "):
            expected.append(line[len("kotlin "):] if line.startswith("kotlin ") else line)
except FileNotFoundError:
    pass
for name, ls in (("swift", sw), ("kotlin", kt))[swift_path == "-":]:
    settled = sum(1 for x in ls if x.startswith("settled "))
    print("%s vs Chrome: %d fixtures, %d boxes; %d fixtures off by more than 1 px (settled), %d after a relayout"
          % (name, nfix, nboxes, settled, len(ls) - settled))
if update:
    with open(expected_path, "w") as f:
        f.write("\n".join(head + lines) + "\n")
    print("updated", expected_path)
    sys.exit(0)
new = [x for x in lines if x not in expected]
gone = [x for x in expected if x not in lines]
for x in new:
    print("NEW (not in expected.txt):", x)
for x in gone:
    print("GONE (expected.txt lists it; drop or change the line):", x)
sys.exit(1 if new or gone else 0)
