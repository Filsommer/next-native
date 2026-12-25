# Shrinks a case on which the C++ harness and the Taffy oracle differ (delta debugging over items and values).
# Usage: python3 -I reduce.py <harness> <oracle> "<case line>"
import sys, subprocess, math
harness, oracle, line = sys.argv[1], sys.argv[2], sys.argv[3]
def outputs(tokens):
    s = ' '.join(tokens) + '\n'
    a = subprocess.run([harness, 'run'], input=s, capture_output=True, text=True).stdout.strip()
    b = subprocess.run([oracle], input=s, capture_output=True, text=True).stdout.strip()
    return a, b
def differs(tokens):
    a, b = outputs(tokens)
    if not a.startswith('ok') or not b.startswith('ok'): return False
    x, y = a.split()[1:], b.split()[1:]
    if len(x) != len(y): return True
    return any(not (abs(float(p) - float(q)) <= 0.01 or (math.isnan(float(p)) and math.isnan(float(q)))) for p, q in zip(x, y))
t = line.split()
assert differs(t), 'no difference'
nc = int(t[0])
def items(t):
    nc = int(t[0]); n = int(t[nc + 1]); return nc, n
changed = True
while changed:
    changed = False
    nc, n = items(t)
    for k in range(n - 1, -1, -1):  # drop items
        nc, n = items(t)
        if n <= 1: break
        start = nc + 2 + k * 51
        cand = t[:nc + 1] + [str(n - 1)] + t[nc + 2:start] + t[start + 51:]
        if differs(cand): t = cand; changed = True
    for i in range(1, len(t)):  # simplify values
        if i == nc + 1: continue
        for v in ('0', 'NaN', '1'):
            if t[i] == v: break
            cand = t[:]; cand[i] = v
            try:
                if differs(cand): t = cand; changed = True; break
            except Exception: pass
print(' '.join(t))
a, b = outputs(t)
print('cpp  ', a); print('taffy', b)
