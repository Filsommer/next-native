# Prints a case line (harness/oracle format) as CSS-ish text. Usage: python3 -I show.py "<case line>"
import sys
t = sys.argv[1].split(); v = [float(x) if x not in ('NaN', 'nan') else float('nan') for x in t]
TAG = {0: 'auto', 1: 'px', 2: '%', 3: 'fr', 4: 'min-content', 5: 'max-content', 6: 'fit-content(px)', 7: 'fit-content(%)', 8: 'none'}
def L(tag, val):
    tag = int(tag)
    return {1: f'{val:g}px', 2: f'{val*100:g}%', 3: f'{val:g}fr', 6: f'fit-content({val:g}px)', 7: f'fit-content({val*100:g}%)'}.get(tag, TAG.get(tag, '?'))
nc = int(v[0]); c = v[1:1 + nc]; i = 0
def tracks(singles=False):
    global i
    n = int(c[24 + i]); i += 1; out = []
    for _ in range(n):
        k = int(c[24 + i]); i += 1
        if k == 0: out.append(f'minmax({L(c[24+i], c[25+i])}, {L(c[26+i], c[27+i])})'); i += 4
        else:
            m = int(c[24 + i]); i += 1; ts = []
            for _ in range(m): ts.append(f'minmax({L(c[24+i], c[25+i])}, {L(c[26+i], c[27+i])})'); i += 4
            out.append(f"repeat({'auto-fill' if k == 1 else 'auto-fit'}, {' '.join(ts)})")
    return ' '.join(out) or 'none'
print(f"grid: flow={int(c[0])} gap={L(c[1],c[2])}/{L(c[3],c[4])} align-content={int(c[5])} justify-content={int(c[6])} align-items={int(c[7])} justify-items={int(c[8])}")
print(f"  known={c[9]}x{c[10]} avail={c[11]}x{c[12]} min-w={c[13]} max-w={c[14]} min-h={c[15]} max-h={c[16]}")
print('  columns:', tracks()); print('  rows:', tracks()); print('  auto-columns:', tracks(True)); print('  auto-rows:', tracks(True))
n = int(v[1 + nc]); p = 2 + nc
for k in range(n):
    d = v[p:p + 48]; m = v[p + 48:p + 51]; p += 51
    gl = lambda a, b: {0: 'auto', 1: f'{int(b)}', 2: f'span {int(b)}'}.get(int(a), '?')
    print(f"item {k}: col {gl(d[0],d[1])}/{gl(d[2],d[3])} row {gl(d[4],d[5])}/{gl(d[6],d[7])} size {L(d[8],d[9])}x{L(d[10],d[11])} min {L(d[12],d[13])}x{L(d[14],d[15])} max {L(d[16],d[17])}x{L(d[18],d[19])}")
    print(f"   margin {' '.join(L(d[20+2*j], d[21+2*j]) for j in range(4))} padding {' '.join(L(d[28+2*j], d[29+2*j]) for j in range(4))} border {d[36:40]} box={int(d[40])} ar={d[41]} overflow={int(d[42])},{int(d[43])} align-self={int(d[44])} justify-self={int(d[45])} flags={int(d[46])} content min={m[0]} max={m[1]} line={m[2]}")
