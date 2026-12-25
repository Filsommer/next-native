"""chrome-json.py <chrome-layout.json> <spec.json> <chrome.json>: chrome.json (compare.py's oracle) from a new
chrome-oracle.mjs run (ios/Tests/YogaUpstream/chrome-oracle.mjs <yoga-3.2.1> <dir>: <dir>/chrome-layout.json; take the
Chrome lock) for run.sh's fixtures (<out>/spec/spec.json): {"chrome": version, "layout": {test: {node: [l, t, w, h]}}}."""
import json
import sys

layout, spec, out = sys.argv[1:4]
c = json.load(open(layout))
ids = {x["id"][1:] for x in json.load(open(spec))["cases"]}
boxes = {t: {n: [b["left"], b["top"], b["width"], b["height"]] for n, b in v.items()} for t, v in c["layout"].items() if t in ids}
json.dump({"chrome": c["chrome"], "layout": dict(sorted(boxes.items()))}, open(out, "w"), separators=(",", ":"))
print("chrome-json: %s, %d fixtures" % (c["chrome"], len(boxes)))
