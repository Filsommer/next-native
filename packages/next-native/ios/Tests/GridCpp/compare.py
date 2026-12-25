# Compares the C++ harness's output with the Taffy oracle's, line by line (one case per line): sizes within 0.01 px
# (or 1e-4 relative). Usage: python3 -I compare.py cases.txt cpp.txt taffy.txt [max-reported]
import sys, math
cases, cpp, taffy = (open(p).read().splitlines() for p in sys.argv[1:4])
limit = int(sys.argv[4]) if len(sys.argv) > 4 else 5
if len(cpp) != len(taffy):
    print(f'{len(cpp)} results for {len(taffy)} oracle results'); sys.exit(1)
same = diff = skipped = 0
for i, (c, t) in enumerate(zip(cpp, taffy)):
    if not t.startswith('ok') or not c.startswith('ok'):
        if t.startswith('skip') or t.startswith('panic'):
            skipped += 1
            continue
    a, b = c.split()[1:], t.split()[1:]
    ok = c.split()[0] == t.split()[0] and len(a) == len(b)
    if ok:
        for x, y in zip(map(float, a), map(float, b)):
            if math.isnan(x) and math.isnan(y): continue
            if not (abs(x - y) <= 0.01 or abs(x - y) <= 1e-4 * max(abs(x), abs(y))):
                ok = False; break
    if ok: same += 1
    else:
        diff += 1
        if diff <= limit:
            print(f'case {i}:\n  cpp   {c}\n  taffy {t}\n  input {cases[i]}')
print(f'{same} same, {diff} differ, {skipped} skipped (of {len(taffy)})')
sys.exit(1 if diff else 0)
