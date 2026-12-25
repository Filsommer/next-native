"""Compares Yoga's upstream test suite on upstream 3.2.1's sources and on the vendored Yoga (run.sh).

compare.py check|list <out dir> <expected.txt>

<out dir>: upstream.json / ours.json (the suite as shipped), upstream-disabled.json / ours-disabled.json (the generated
tests Yoga disables, run without their GTEST_SKIP: Yoga's result there is not Chrome's).
expected.txt: "<Suite.test> <class>: <reason>" per line, '#' starts a comment. Classes:
  web       fails on ours, passes on upstream: ours is the CSS / Chrome result, the test keeps Yoga's behaviour
  internal  fails on ours, passes on upstream: a hand-written test of a Yoga internal we changed (no layout result)
  chrome    a test Yoga disables (its result is not Chrome's) that ours passes: it must keep passing
Every other test must pass on ours, except the disabled ones (expected to fail on both: Yoga's known gaps).
check: exit 1 on any test whose result on ours is not the expected one, or a test failing on upstream's sources.
"""

import json
import os
import sys


def results(path):
    if not os.path.exists(path):
        sys.exit("yoga-upstream: FAIL: no %s (the binary crashed or did not build: see its .log)" % path)
    with open(path) as f:
        data = json.load(f)
    out = {}
    for suite in data.get("testsuites", []):
        for t in suite.get("testsuite", []):
            name = "%s.%s" % (suite["name"], t["name"])
            fails = t.get("failures") or []
            if t.get("result") == "SKIPPED":
                out[name] = ("skip", "")
            elif fails:
                msg = fails[0].get("failure", "").strip().splitlines()
                # gtest: "<file>:<line>\nExpected equality of these values:\n  <a>\n    Which is: x\n  <b>\n    Which is: y"
                out[name] = ("fail", " / ".join(m.strip() for m in msg[1:7]) if msg else "")
            else:
                out[name] = ("pass", "")
    return out


def expected(path):
    out = {}
    with open(path) as f:
        for line in f:
            line = line.split("#", 1)[0].strip()
            if line:
                name, _, why = line.partition(" ")
                cls = why.strip().split(":", 1)[0]
                if cls not in ("web", "internal", "chrome"):
                    sys.exit("yoga-upstream: expected.txt: %s: unknown class %r" % (name, cls))
                out[name] = cls
    return out


def main():
    mode, out, exp_path = sys.argv[1:4]
    if mode == "scale":
        up, ours = results(os.path.join(out, "upstream-scale.json")), results(os.path.join(out, "ours-scale.json"))
        diff = [n for n in sorted(set(up) | set(ours)) if up.get(n) != ours.get(n)]
        for n in diff:
            a, b = up.get(n, ("missing", "")), ours.get(n, ("missing", ""))
            print("%-62s upstream %-5s %s\n%-62s ours     %-5s %s" % (n, a[0], a[1][:160], "", b[0], b[1][:160]))
        print("yoga-upstream scale: %d tests: upstream %d pass, ours %d pass; %d differ (status or failing values)" % (
            len(up), sum(1 for v in up.values() if v[0] == "pass"), sum(1 for v in ours.values() if v[0] == "pass"), len(diff)))
        return 0
    up, ours = results(os.path.join(out, "upstream.json")), results(os.path.join(out, "ours.json"))
    up_dis = results(os.path.join(out, "upstream-disabled.json"))
    ours_dis = results(os.path.join(out, "ours-disabled.json"))
    exp = expected(exp_path)
    disabled = set(up_dis)
    names = sorted(set(up) | set(ours))
    if mode == "list":
        for n in names:
            a, b = up.get(n, ("missing", ""))[0], ours.get(n, ("missing", ""))[0]
            if n in disabled:
                a, b = up_dis[n][0], ours_dis.get(n, ("missing", ""))[0]
                tag = "disabled"
            else:
                tag = ""
            if a != b or tag:
                detail = (ours_dis if tag else ours).get(n, ("", ""))[1]
                print("%-62s %-8s upstream %-5s ours %-5s %s" % (n, tag, a, b, detail[:220]))
        return 0
    problems = []
    for n in names:
        if n in disabled:
            got, want = ours_dis.get(n, ("missing", ""))[0], "pass" if exp.get(n) == "chrome" else "fail"
            if got != want:
                problems.append("%s (Yoga disables it): ours %s, expected %s%s" % (
                    n, got, want, ": add it as 'chrome:'" if got == "pass" else ": drop or fix its 'chrome:' line"))
            continue
        a, b = up.get(n, ("missing", ""))[0], ours.get(n, ("missing", ""))[0]
        if a != "pass":
            problems.append("%s fails on upstream's sources: %s" % (n, up.get(n, ("", ""))[1][:300]))
        want = "fail" if exp.get(n) in ("web", "internal") else "pass"
        if b != want:
            problems.append("%s: ours %s, expected %s%s" % (
                n, b, want, (": " + ours.get(n, ("", ""))[1][:300]) if b == "fail" else ": drop its line from expected.txt"))
    for n in exp:
        if n not in up and n not in disabled:
            problems.append("%s: listed in expected.txt, not in the suite" % n)
    for p in problems:
        print("UNEXPECTED " + p)
    run = [n for n in names if n not in disabled]
    print("yoga-upstream: %s: %d tests: upstream %d pass, ours %d pass (%d listed: %s); Yoga-disabled %d: upstream %d pass, ours %d pass; %d unexpected"
          % ("FAIL" if problems else "pass", len(run),
             sum(1 for n in run if up.get(n, ("",))[0] == "pass"),
             sum(1 for n in run if ours.get(n, ("",))[0] == "pass"),
             sum(1 for n in exp if exp[n] != "chrome"),
             ", ".join("%d %s" % (sum(1 for v in exp.values() if v == c), c) for c in ("web", "internal") if c in exp.values()) or "none",
             len(disabled), sum(1 for v in up_dis.values() if v[0] == "pass"),
             sum(1 for v in ours_dis.values() if v[0] == "pass"), len(problems)))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
