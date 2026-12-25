"""spec.py <yoga-3.2.1 dir> <out dir> <root> [--no-text]: Yoga's gentest fixtures as a spec for the runtimes' NNDocument:
yoga-fixtures/run.sh (both twins: ios/Tests/YogaFixtures/main.swift, YogaFixtures.kt) and the Catalyst probe's
data-driven DOM block (print "VAR <tag> <id> x y w h").
--no-text: without the fixtures with text (the JVM has no android.graphics text: run.sh's golden set), listed in text.json.

Every fixture box gets gentest's stylesheet (test-template.html) inline, then its own style; shorthands are expanded to
the longhands NNDocument's inline styles take. Fixtures using Yoga-only properties (start / end edges: margin-start,
start, padding-end, …: not CSS, Chrome ignores them) are left out. Box ids: <test>~<gentest node name>.
<root>: a tree with Ahem at ahem.ttf (the table's font file is relative to it).
Also next-native's own fixtures, fixtures/*.html (gentest's format; their Chrome boxes: chrome-oracle.mjs on a copy of
Yoga's tree whose gentest/fixtures holds them, then chrome-json.py; NNSafeAlignmentTest.html: tw-safe-alignment).
"""

import html.parser
import json
import os
import re
import sys

yoga, out, root = sys.argv[1:4]
no_text = "--no-text" in sys.argv[4:]
TEMPLATE = {"box-sizing": "border-box", "position": "relative", "display": "flex", "flex-direction": "column",
            "align-items": "stretch", "align-content": "flex-start", "justify-content": "flex-start", "flex-shrink": "0",
            "border-style": "solid", "border-width": "0px", "font-family": "A", "font-size": "10px", "line-height": "1"}
YOGA_ONLY = re.compile(r"(^|-)(start|end)(-|$)")
SIDES = ("top", "right", "bottom", "left")


def four(v):
    p = v.split()
    return p + p[1:2] if len(p) == 3 else (p * 4)[:4] if len(p) < 3 else p


def expand(style):
    s = {}
    for k, v in style.items():
        if k in ("margin", "padding"):
            s.update({f"{k}-{side}": x for side, x in zip(SIDES, four(v))})
        elif k == "border-width":
            s.update({f"border-{side}-width": x for side, x in zip(SIDES, four(v))})
        elif k in ("border", "border-top", "border-right", "border-bottom", "border-left"):
            w = next((x for x in v.split() if re.match(r"^[\d.]+px$", x)), "0px")
            for side in (SIDES if k == "border" else (k[7:],)):
                s[f"border-{side}-width"] = w
        elif k in ("margin-block", "margin-inline"):
            a, b = (v.split() * 2)[:2]
            s.update(dict(zip(("margin-top", "margin-bottom") if k == "margin-block" else ("margin-left", "margin-right"), (a, b))))
        elif k == "gap":
            a, b = (v.split() * 2)[:2]
            s["row-gap"], s["column-gap"] = a, b
        elif k == "flex":
            p = v.split()
            if p == ["none"]:
                p = ["0", "0", "auto"]
            elif p == ["auto"]:
                p = ["1", "1", "auto"]
            if len(p) == 1:
                p = [p[0], "1", "0%"] if re.match(r"^[\d.]+$", p[0]) else ["1", "1", p[0]]
            elif len(p) == 2:
                p = [p[0], p[1], "0%"] if re.match(r"^[\d.]+$", p[1]) else [p[0], "1", p[1]]
            s.update({"flex-grow": p[0], "flex-shrink": p[1], "flex-basis": p[2]})
        elif k == "border-style":
            s.update({f"border-{side}-style": v for side in SIDES})
        else:
            s[k] = v
    return s


UNITLESS = {"flex", "flex-grow", "flex-shrink", "aspect-ratio", "line-height", "order", "z-index", "opacity"}


def valid(k, v):
    """CSS drops a length without a unit (`height: 75`, in a few fixtures); gentest's expectations are Chrome's, so do the same."""
    return k in UNITLESS or not re.fullmatch(r"-?[\d.]*[1-9][\d.]*", v)


def camel(k):
    return re.sub(r"-(\w)", lambda m: m.group(1).upper(), k)


def value(k, v):
    if k == "line-height":
        return float(v)
    if re.fullmatch(r"-?[\d.]+px", v):
        return float(v[:-2])
    if re.fullmatch(r"-?[\d.]+", v) and k not in ("aspect-ratio",):
        return float(v)
    return v


class Parser(html.parser.HTMLParser):
    def __init__(self):
        super().__init__()
        self.stack, self.cases = [], []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        style = {}
        for decl in (a.get("style") or "").split(";"):
            if ":" in decl and decl.split(":", 1)[1].strip():
                k, v = decl.split(":", 1)
                style[k.strip()] = v.strip()
        box = {"tag": "div", "style": style, "kids": [], "text": None, "props": {}, "yogaOnly": any(YOGA_ONLY.search(k) for k in style)}
        if self.stack:
            self.stack[-1]["kids"].append(box)
        else:
            box["test"] = a.get("id")
            self.cases.append(box)
        self.stack.append(box)

    def handle_endtag(self, tag):
        self.stack.pop()

    def handle_data(self, data):
        if self.stack and data.strip():
            self.stack[-1]["text"] = (self.stack[-1]["text"] or "") + data.strip()


def finish(box, test, name, top):
    style = expand({**TEMPLATE, **({"position": "absolute"} if top else {}), **{k: v for k, v in box["style"].items() if valid(k, v)}})
    kids = [finish(k, test, f"{name}_child{i}", False) for i, k in enumerate(box["kids"])]
    return {"id": f"{test}~{name}", "tag": "div", "style": {camel(k): value(k, v) for k, v in style.items()},
            "props": {}, "text": box["text"], "kids": kids}


def yoga_only(box):
    return box["yogaOnly"] or any(yoga_only(k) for k in box["kids"])


def has_text(box):
    return bool(box["text"]) or any(has_text(k) for k in box["kids"])


p = Parser()
# Yoga's fixtures, then next-native's own in gentest's format (fixtures/: Chrome's boxes in chrome.json too)
for fx in (os.path.join(yoga, "gentest/fixtures"), os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures")):
    for f in sorted(os.listdir(fx)):
        if f.endswith(".html"):
            p.feed(open(os.path.join(fx, f)).read())
cases, skipped, text = [], [], []
for c in p.cases:
    if not c.get("test"):
        continue
    (skipped if yoga_only(c) else text if no_text and has_text(c) else cases).append(c)
table = '''{"v": 1, "rem": 16, "inherited": ["fontFamily", "fontSize", "lineHeight", "direction", "whiteSpace"],
 "fonts": {"A": {"faces": [{"weight": [100, 900], "style": "normal", "files": [{"url": "ahem.ttf"}]}]}},
 "tags": {"*": [[0, "", {"margin": 0, "padding": 0}]], "html": [[1, "", {"display": "block"}]], "div": [[1, "", {"display": "block"}]]}}'''
os.makedirs(out, exist_ok=True)
json.dump({"root": root, "table": table,
           "cases": [{"id": "W" + c["test"], "box": finish(c, c["test"], "root", True)} for c in cases]},
          open(os.path.join(out, "spec.json"), "w"))
json.dump([c["test"] for c in skipped], open(os.path.join(out, "skipped.json"), "w"))
if no_text:
    json.dump([c["test"] for c in text], open(os.path.join(out, "text.json"), "w"))
print(f"fixtures-spec: {len(cases)} fixtures, {len(skipped)} left out (Yoga-only start/end properties)"
      + (f", {len(text)} with text left out" if no_text else ""))
