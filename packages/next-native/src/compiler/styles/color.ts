// CSS Color 4 math: any color -> XYZ-D65 -> "#rrggbb[aa]" when inside sRGB, else {"p3":[r,g,b,a]} (Display P3,
// gamma-encoded) so wide-gamut Tailwind colors (oklch/lab) survive like they do in Safari.
import type { Ast, Conversion, Scheme } from './context.ts';

type V3 = [number, number, number];
type M3 = readonly V3[];
const mul = (m: M3, v: V3): V3 => [
  m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
  m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
  m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
];
const XYZ65_TO_LSRGB: M3 = [[3.2409699419045226, -1.537383177570094, -0.4986107602930034], [-0.9692436362808796, 1.8759675015077202, 0.04155505740717559], [0.05563007969699366, -0.20397695888897652, 1.0569715142428786]];
const LSRGB_TO_XYZ65: M3 = [[0.41239079926595934, 0.357584339383878, 0.1804807884018343], [0.21263900587151027, 0.715168678767756, 0.07219231536073371], [0.01933081871559182, 0.11919477979462598, 0.9505321522496607]];
const XYZ65_TO_LP3: M3 = [[2.4934969119414254, -0.9313836179191239, -0.40271078445071684], [-0.8294889695615747, 1.7626640603183463, 0.023624685841943577], [0.03584583024378447, -0.07617238926804182, 0.9568845240076872]];
const LP3_TO_XYZ65: M3 = [[0.4865709486482162, 0.26566769316909306, 0.1982172852343625], [0.2289745640697488, 0.6917385218365064, 0.079286914093745], [0, 0.04511338185890264, 1.043944368900976]];
const D50_TO_D65: M3 = [[0.955473421488075, -0.02309845494876471, 0.06325924320057072], [-0.0283697093338637, 1.0099953980813041, 0.021041441191917323], [0.012314014864481998, -0.020507649298898964, 1.330365926242124]];
const A98_TO_XYZ65: M3 = [[0.5766690429101305, 0.1855582379065463, 0.1882286462349947], [0.29734497525053605, 0.6273635662554661, 0.0752914584939979], [0.02703136138641234, 0.07068885253582723, 0.9913375368376388]];
const PROPHOTO_TO_XYZ50: M3 = [[0.7977666449006423, 0.13518129740053308, 0.0313477341283922], [0.2880748288194013, 0.711835234241873, 0.00008993693872564], [0, 0, 0.8251046025104602]];
const REC2020_TO_XYZ65: M3 = [[0.6369580483012914, 0.14461690358620832, 0.1688809751641721], [0.2627002120112671, 0.6779980715188708, 0.05930171646986196], [0, 0.028072693049087428, 1.060985057710791]];
const OKLAB_TO_LMS: M3 = [[1, 0.3963377773761749, 0.2158037573099136], [1, -0.1055613458156586, -0.0638541728258133], [1, -0.0894841775298119, -1.2914855480194092]];
const LMS_TO_XYZ65: M3 = [[1.2268798758459243, -0.5578149944602171, 0.2813910456659647], [-0.0405757452148008, 1.112286803280317, -0.0717110580655164], [-0.0763729366746601, -0.4214933324022432, 1.5869240198367816]];

const toLinear = (c: number) => { const a = Math.abs(c); return a <= 0.04045 ? c / 12.92 : Math.sign(c) * Math.pow((a + 0.055) / 1.055, 2.4); };
const toGamma = (c: number) => { const a = Math.abs(c); return a > 0.0031308 ? Math.sign(c) * (1.055 * Math.pow(a, 1 / 2.4) - 0.055) : 12.92 * c; };
/** `none` and NaN components count as 0 */
const z = (x: number | null | undefined) => (x == null || Number.isNaN(x) ? 0 : x);
const linear3 = (v: V3): V3 => [toLinear(v[0]), toLinear(v[1]), toLinear(v[2])];

function labToXyz65(L: number, a: number, b: number): V3 {
  const k = 24389 / 27, e = 216 / 24389, white = [0.3457 / 0.3585, 1, (1 - 0.3457 - 0.3585) / 0.3585];
  const f1 = (L + 16) / 116, f0 = a / 500 + f1, f2 = f1 - b / 200;
  const x = f0 ** 3 > e ? f0 ** 3 : (116 * f0 - 16) / k;
  const y = L > k * e ? ((L + 16) / 116) ** 3 : L / k;
  const zz = f2 ** 3 > e ? f2 ** 3 : (116 * f2 - 16) / k;
  return mul(D50_TO_D65, [x * white[0], y * white[1], zz * white[2]]);
}
function oklabToXyz65(L: number, a: number, b: number): V3 {
  const lms = mul(OKLAB_TO_LMS, [L, a, b]);
  return mul(LMS_TO_XYZ65, [lms[0] ** 3, lms[1] ** 3, lms[2] ** 3]);
}
function hslToSrgb(h: number, s: number, l: number): V3 {
  const f = (k0: number) => { const k = (k0 + h / 30) % 12; const a = s * Math.min(l, 1 - l); return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return [f(0), f(8), f(4)];
}
function hwbToSrgb(h: number, w: number, b: number): V3 {
  if (w + b >= 1) { const g = w / (w + b); return [g, g, g]; }
  const rgb = hslToSrgb(h, 1, 0.5);
  return [rgb[0] * (1 - w - b) + w, rgb[1] * (1 - w - b) + w, rgb[2] * (1 - w - b) + w];
}
/** CSS Color 4 §9.3/§9.4: chroma below 0 is 0, Lab/LCH lightness is clamped to 0…100, OKLab/OKLCH lightness to 0…1 */
const polar = (c: Ast) => { const h = (z(c.h) * Math.PI) / 180, C = Math.max(0, z(c.c)); return [C * Math.cos(h), C * Math.sin(h)]; };
const clampL = (l: number, max: number) => Math.min(max, Math.max(0, l));

function toXyz(cx: Conversion, c: Ast): V3 | null {
  switch (c.type) {
    case 'rgb': return mul(LSRGB_TO_XYZ65, linear3([z(c.r) / 255, z(c.g) / 255, z(c.b) / 255]));
    case 'srgb': return mul(LSRGB_TO_XYZ65, linear3([z(c.r), z(c.g), z(c.b)]));
    case 'srgb-linear': return mul(LSRGB_TO_XYZ65, [z(c.r), z(c.g), z(c.b)]);
    case 'display-p3': return mul(LP3_TO_XYZ65, linear3([z(c.r), z(c.g), z(c.b)]));
    case 'xyz-d65': return [z(c.x), z(c.y), z(c.z)];
    case 'xyz-d50': return mul(D50_TO_D65, [z(c.x), z(c.y), z(c.z)]);
    case 'lab': return labToXyz65(clampL(z(c.l), 100), z(c.a), z(c.b));
    case 'lch': { const [a, b] = polar(c); return labToXyz65(clampL(z(c.l), 100), a, b); }
    case 'oklab': return oklabToXyz65(clampL(z(c.l), 1), z(c.a), z(c.b));
    case 'oklch': { const [a, b] = polar(c); return oklabToXyz65(clampL(z(c.l), 1), a, b); }
    case 'hsl': return mul(LSRGB_TO_XYZ65, linear3(hslToSrgb(z(c.h), z(c.s), z(c.l))));
    case 'hwb': return mul(LSRGB_TO_XYZ65, linear3(hwbToSrgb(z(c.h), z(c.w), z(c.b))));
    // CSS Color 4 §10.5–10.7: the space's transfer function, then its primaries to XYZ (prophoto-rgb's are D50)
    case 'a98-rgb': return mul(A98_TO_XYZ65, [z(c.r), z(c.g), z(c.b)].map((v) => Math.sign(v) * Math.abs(v) ** (563 / 256)) as V3);
    case 'prophoto-rgb': return mul(D50_TO_D65, mul(PROPHOTO_TO_XYZ50, [z(c.r), z(c.g), z(c.b)]
      .map((v) => (Math.abs(v) <= 16 / 512 ? v / 16 : Math.sign(v) * Math.abs(v) ** 1.8)) as V3));
    case 'rec2020': {
      const a = 1.09929682680944, b = 0.018053968510807;
      return mul(REC2020_TO_XYZ65, [z(c.r), z(c.g), z(c.b)].map((v) => (Math.abs(v) < b * 4.5 ? v / 4.5 : Math.sign(v) * ((Math.abs(v) + a - 1) / a) ** (1 / 0.45))) as V3);
    }
    default: cx.warn('color', `unsupported color type ${c.type}`); return null;
  }
}

const hex2 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
const EPS = 0.0005;
const inGamut = (v: V3) => v.every((x) => x >= -EPS && x <= 1 + EPS);

export type NativeColor = string | { p3: number[] } | { $css: string };

/** A native color as CSS text (a runtime template's piece). */
export function nativeColorText(n: NativeColor): string {
  if (typeof n === 'string') return n === 'currentColor' ? 'currentcolor' : n;
  if ('$css' in n) return n.$css;
  const [r, g, b, a] = n.p3;
  return `color(display-p3 ${r} ${g} ${b} / ${a})`;
}

/** A color that depends on the color scheme: the same color when both sides are, else the runtime template
 *  `light-dark(<light>, <dark>)`, which each runtime resolves against the element's used color-scheme (CSS Color 5 §2,
 *  CSS Color Adjust 1 §2.1: `normal` is light; NNStyleResolver.usesDark), not the device's. */
function schemed(light: NativeColor, dark: NativeColor): NativeColor {
  return JSON.stringify(light) === JSON.stringify(dark) ? light : { $css: `light-dark(${nativeColorText(light)}, ${nativeColorText(dark)})` };
}

/** Native color: "#rrggbb" | "#rrggbbaa" (sRGB) | {p3:[r,g,b,a]} (outside sRGB) | "currentColor" | {$css: "light-dark(…)"}
 *  (light-dark() and the system colors whose sides differ). `scheme` is the document's (theme vars), not these sides'. */
export function nativeColor(cx: Conversion, c: Ast, scheme: Scheme): NativeColor {
  if (c.type === 'light-dark') return schemed(nativeColor(cx, c.light, 'light'), nativeColor(cx, c.dark, 'dark'));
  if (c.type === 'currentcolor') return 'currentColor';
  if (typeof c === 'string' || c.type === 'system') {
    const name = String(c.value ?? c);
    return schemed(systemColor(cx, name, 'light'), systemColor(cx, name, 'dark'));
  }
  const xyz = toXyz(cx, c);
  if (!xyz) return 'transparent';
  const alpha = z(c.alpha ?? 1);
  const lin = mul(XYZ65_TO_LSRGB, xyz);
  if (inGamut(lin)) return '#' + lin.map((v) => hex2(toGamma(v))).join('') + (alpha >= 1 ? '' : hex2(alpha));
  // outside Display P3 too: unclipped (extended components), so that the screen clips it once, in its own gamut, as
  // Chrome 156 draws it (an sRGB screen and the simulators' screenshots: sRGB, a P3 iPhone: P3; WPT lch-l-over-100-2);
  // clipping to P3 here first gave another hue on sRGB screens (Android draws sRGB)
  const p3 = mul(XYZ65_TO_LP3, xyz);
  const inP3 = inGamut(p3);
  return { p3: [...p3.map((v) => +toGamma(inP3 ? Math.min(1, Math.max(0, v)) : v).toFixed(4)), +alpha.toFixed(4)] };
}

/** CSS Color 4 §6.2 system colors (and the deprecated ones, §6.3, as the colors they map to), as Chrome 156 computes
 *  them in each scheme (measured with getComputedStyle; Safari's differ only in shades of the form controls). */
const SYSTEM: Record<string, [string, string]> = {
  accentcolor: ['#0075ff', '#0075ff'], accentcolortext: ['#ffffff', '#ffffff'], activetext: ['#ff0000', '#ff0000'],
  buttonborder: ['#000000', '#ffffff'], buttonface: ['#efefef', '#6b6b6b'], buttontext: ['#000000', '#ffffff'],
  canvas: ['#ffffff', '#121212'], canvastext: ['#000000', '#ffffff'], field: ['#ffffff', '#3b3b3b'], fieldtext: ['#000000', '#ffffff'],
  graytext: ['#808080', '#808080'], highlight: ['#80bcfe99', '#b3d7ffcc'], highlighttext: ['#000000', '#000000'],
  linktext: ['#0000ee', '#9e9eff'], mark: ['#ffff00', '#ffff00'], marktext: ['#000000', '#000000'],
  selecteditem: ['#b3d7ff', '#99c8ff'], selecteditemtext: ['#000000', '#3b3b3b'], visitedtext: ['#551a8b', '#d0adf0'],
};
const DEPRECATED: Record<string, string> = {
  activeborder: 'buttonborder', activecaption: 'canvas', appworkspace: 'canvas', background: 'canvas', buttonhighlight: 'buttonface',
  buttonshadow: 'buttonface', captiontext: 'canvastext', inactiveborder: 'buttonborder', inactivecaption: 'canvas',
  inactivecaptiontext: 'graytext', infobackground: 'canvas', infotext: 'canvastext', menu: 'canvas', menutext: 'canvastext',
  scrollbar: 'canvas', threeddarkshadow: 'buttonborder', threedface: 'buttonface', threedhighlight: 'buttonborder',
  threedlightshadow: 'buttonborder', threedshadow: 'buttonborder', window: 'canvas', windowframe: 'buttonborder', windowtext: 'canvastext',
};
function systemColor(cx: Conversion, name: string, scheme: Scheme): string {
  const k = name.toLowerCase(), pair = SYSTEM[DEPRECATED[k] ?? k];
  if (!pair) { cx.warn('color', `unsupported system color ${name}`); return 'transparent'; }
  return pair[scheme === 'dark' ? 1 : 0];
}
