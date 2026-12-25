"""Fixed tables in the Swift and Kotlin host documents. Widths from Chrome 158 at 400 CSS px."""
import json
import sys


cases = []
expected = {}


def table(name, widths, cells, *, style=None, span=False, first_row=False):
    settings = dict(width=400, tableLayout="fixed", borderCollapse="collapse")
    settings.update(style or {})
    cols = [] if first_row else [dict(tag="col", style={"width": w}) for w in widths]
    if span:
        first = [dict(tag="td", props={"colSpan": 2}, style={"width": "60%"}),
                 dict(tag="td", style={"width": 100}), dict(tag="td", style={"width": "40%"})]
    elif first_row:
        first = [dict(tag="td", style={"width": w}) for w in widths]
    else:
        first = [dict(tag="td") for _ in cells]
    row = [dict(tag="td", id=f"{name}~{i}", style={"height": 2}) for i in range(len(cells))]
    children = [dict(tag="colgroup", kids=cols)] if cols else []
    children.append(dict(tag="tbody", kids=[dict(tag="tr", kids=first), dict(tag="tr", kids=row)]))
    grid = dict(tag="table", id=f"{name}~table", style=settings, kids=children)
    cases.append(dict(id=name, box=dict(tag="div", style={"width": 400}, kids=[grid])))
    expected[f"{name}~table"] = sum(cells) + settings.get("borderSpacing", 0) * (len(cells) + 1)
    for i, width in enumerate(cells):
        expected[f"{name}~{i}"] = width


mixed = ["42%", 88, "32%", "26%", 0]
table("mixed", mixed, [131.03125, 88, 99.828125, 81.140625, 0])
table("min", mixed, [173.03125, 88, 131.828125, 107.140625, 0], style=dict(minWidth=500))
table("min-full", mixed, [173.03125, 88, 131.828125, 107.140625, 0], style=dict(width="100%", minWidth=500))
table("gaps", mixed, [120.953125, 88, 92.15625, 74.890625, 0], style=dict(borderCollapse="separate", borderSpacing=4))
table("no-room", ["50%", 80, "50%", "auto"], [160, 80, 160, 0])
table("oversubscribed", ["60%", 80, "60%"], [160, 80, 160])
table("spare", ["10%", 80, "10%"], [40, 320, 40])
table("auto", ["10%", 80, "10%", "auto"], [40, 80, 40, 240])
table("lengths", [80, 120, "auto"], [80, 120, 200])
table("overflow", [300, 200, 0], [300, 200, 0])
table("zero", [300, 200, "10%"], [300, 200, 0])
table("zero-pair", [300, 200, "50%", "50%"], [300, 200, 0, 0])
table("full", ["100%", 200], [200, 200])
table("zero-width", ["50%", 200, "50%"], [0, 200, 0], style=dict(width=0))
table("scaled", ["60%", "40%", "40%"], [171.421875, 114.28125, 114.296875])
table("cells", ["40%", 100, "60%"], [120, 100, 180], first_row=True)
table("span", [], [90, 90, 100, 120], span=True)
table("override", ["40%", 100, "60%"], [85.703125, 100, 128.5625, 85.734375], span=True)

if len(sys.argv) == 1:
    tags = dict(div="block", table="table", colgroup="table-column-group", col="table-column",
                tbody="table-row-group", tr="table-row", td="table-cell")
    styles = dict(v=1, rem=16, inherited=[], tags={k: [[1, "", {"display": v}]] for k, v in tags.items()})
    json.dump(dict(table=json.dumps(styles), cases=cases), sys.stdout)
else:
    for path in sys.argv[1:]:
        with open(path) as dump:
            widths = {(p[0], p[1]): float(p[4]) for p in map(str.split, dump) if len(p) == 6}
        for phase in ("settled", "again"):
            for key, want in expected.items():
                got = widths.get((phase, key))
                if got is None or not abs(got - want) <= 0.51:
                    sys.exit(f"{path} {phase} {key}: got {got}, Chrome {want}")
        print(f"fixed columns: {len(cases)} tables agree with Chrome before and after relayout ({path})")
