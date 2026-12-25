// UA stylesheet subset (HTML spec rendering section / WebKit html.css), parsed through the same pipeline at the
// lowest cascade origin. It gives tags their display type (block vs inline drives native text runs) and default
// typography for non-Tailwind apps. Safari parity: the default font is Times. Colours are Chrome's system colours
// (Canvas, CanvasText, LinkText, Field…): their dark side once the element's used color-scheme is dark (html-elements-3).
export const UA_CSS = `
html,body,div,main,section,article,header,footer,nav,aside,address,h1,h2,h3,h4,h5,h6,p,ul,ol,dl,dt,dd,form,fieldset,figure,figcaption,blockquote,pre,listing,plaintext,xmp,hr,details,summary,dialog,menu,search,hgroup{display:block}
li{display:list-item}
details>summary{display:list-item;list-style:disclosure-closed inside}
details[open]>summary{list-style-type:disclosure-open}
head,script,style,title,meta,link,template,noscript,base{display:none}
span,a,code,strong,b,em,i,small,kbd,samp,sub,sup,abbr,cite,q,s,strike,u,mark,label,time,var,data,bdi,bdo,br,wbr,del,ins,dfn{display:inline}
img,video,audio,canvas,svg,iframe,button,input,select,textarea,progress,meter,marquee{display:inline-block}
svg{overflow:hidden}
legend{display:block;padding-inline:2px;width:fit-content}
fieldset{margin-inline:2px;padding-block:.35em .625em;padding-inline:.75em;min-inline-size:min-content}
html{color:CanvasText;font-family:-webkit-standard;line-height:normal}
body{margin:8px}
h1{font-size:2em;margin-block:.67em;font-weight:700}
h2{font-size:1.5em;margin-block:.83em;font-weight:700}
h3{font-size:1.17em;margin-block:1em;font-weight:700}
h4{margin-block:1.33em;font-weight:700}
h5{font-size:.83em;margin-block:1.67em;font-weight:700}
h6{font-size:.67em;margin-block:2.33em;font-weight:700}
p,blockquote,figure,ul,ol,menu,pre,listing,plaintext,xmp,dl{margin-block:1em}
ul,ol,menu{padding-inline-start:40px}
[dir=ltr i],[dir=rtl i],[dir=auto i],bdi,output{unicode-bidi:isolate}
bdo,bdo[dir]{unicode-bidi:isolate-override}
textarea[dir=auto i],pre[dir=auto i]{unicode-bidi:plaintext}
ul,menu{list-style-type:disc}
ol{list-style-type:decimal}
ul ul,ol ul,ul menu,ol menu{list-style-type:circle}
ul ul,ul ol,ol ul,ol ol,ul menu,ol menu,menu ul,menu ol{margin-block:0}
blockquote,figure{margin-inline:40px}
dd{margin-inline-start:40px}
sub{vertical-align:sub;font-size:smaller}
sup{vertical-align:super;font-size:smaller}
del,s,strike{text-decoration:line-through}
ins,u{text-decoration:underline}
mark{background-color:yellow;color:black}
abbr[title]{text-decoration:underline dotted}
br[clear=left i]{clear:left}
br[clear=right i]{clear:right}
br[clear=all i],br[clear=both i]{clear:both}
::marker{unicode-bidi:isolate;font-variant-numeric:tabular-nums;white-space:pre;text-transform:none}
b,strong{font-weight:bolder}
em,i,cite,var,address{font-style:italic}
code,kbd,samp,pre,tt,listing,plaintext,xmp{font-family:monospace}
pre,listing,plaintext,xmp{white-space:pre}
a[href]{color:LinkText;text-decoration:underline}
svg a[href]{color:inherit;text-decoration:none}
rp{display:none}
rt{font-size:50%;line-height:normal;text-emphasis:none}
small{font-size:.8333em}
hr{border-width:1px;border-style:solid;border-color:#808080;margin-block:.5em}
input,textarea,select,button{font-family:system-ui;font-size:13.3333px;line-height:normal;letter-spacing:normal;color:FieldText}
input{background-color:Field;border:2px inset #767676;border-image:linear-gradient(#767676,#767676) 1/.5;padding:1px 2px}
textarea{background-color:Field;border:1px solid #767676;padding:2px;font-family:monospace;white-space:pre-wrap}
select{background-color:Field;border:1px solid #767676;padding:0;box-sizing:border-box}
input[type=search]{box-sizing:border-box}
input[type=checkbox],input[type=radio]{background-color:transparent;border:0;padding:0;margin:3px 3px 3px 4px}
input[type=radio]{margin:3px 3px 0 5px}
button,input[type=button],input[type=submit],input[type=reset]{box-sizing:border-box;background-color:ButtonFace;color:ButtonText;border:2px outset #767676;border-image:linear-gradient(#767676,#767676) 1/.5;padding:1px 6px;text-align:center}
input[type=color]{border:1px solid #767676}
input[type=hidden],datalist,option,optgroup{display:none}
table{display:table;border-collapse:separate;border-spacing:2px;border-color:gray;box-sizing:border-box}
caption{display:table-caption;text-align:center}
thead{display:table-header-group;vertical-align:middle;border-color:inherit}
tbody{display:table-row-group;vertical-align:middle;border-color:inherit}
tfoot{display:table-footer-group;vertical-align:middle;border-color:inherit}
tr{display:table-row;vertical-align:inherit;border-color:inherit}
table>tr{vertical-align:middle}
td,th{display:table-cell;vertical-align:inherit;padding:1px}
table[border]:not([border="0"])>tr>td,table[border]:not([border="0"])>tr>th,table[border]:not([border="0"])>*>tr>td,table[border]:not([border="0"])>*>tr>th{border-width:1px;border-style:inset;border-color:inherit}
th{font-weight:bold;text-align:center}
col{display:table-column}
colgroup{display:table-column-group}
dialog{position:absolute;inset-inline:0;width:fit-content;height:fit-content;margin:auto;border:3px solid;padding:1em;background-color:Canvas;color:CanvasText}
dialog:not([open]){display:none}
dialog:modal,dialog:-internal-dialog-in-top-layer{position:fixed;overflow:auto;inset-block:0;max-width:calc(100% - 6px - 2em);max-height:calc(100% - 6px - 2em)}
::backdrop{position:fixed;inset:0}
dialog::backdrop{background-color:rgba(0,0,0,.1)}
[popover]{position:fixed;inset:0;width:fit-content;height:fit-content;margin:auto;border:3px solid;padding:.25em;overflow:auto;color:CanvasText;background-color:Canvas}
[popover]:not(:popover-open):not(dialog[open]){display:none}
dialog:popover-open{display:block}
:popover-open::backdrop{pointer-events:none;background-color:transparent}
progress{box-sizing:border-box;width:10em;height:1em;vertical-align:-.2em}
meter{box-sizing:border-box;width:5em;height:1em;vertical-align:-.2em}
input[type=range]{background-color:transparent;border:0;padding:0;margin:2px}
progress::-webkit-progress-bar{background-color:gray}
progress::-webkit-progress-value{background-color:green}
ol ol ul,ol ul ul,ul ol ul,ul ul ul,ol ol menu,ol ul menu,ul ol menu,ul ul menu{list-style-type:square}
input[type=date],input[type=time],input[type=datetime-local],input[type=month],input[type=week]{font-family:monospace;padding:0 0 0 1px}
input[type=date]:where([data-nn-platform=android],[data-nn-platform=android] *),input[type=time]:where([data-nn-platform=android],[data-nn-platform=android] *),input[type=datetime-local]:where([data-nn-platform=android],[data-nn-platform=android] *),input[type=month]:where([data-nn-platform=android],[data-nn-platform=android] *),input[type=week]:where([data-nn-platform=android],[data-nn-platform=android] *){font-family:system-ui;padding:1px 2px;border:1px solid #a9a9a9;background-color:ButtonFace;width:10em}
input[type=datetime-local]:where([data-nn-platform=android],[data-nn-platform=android] *){width:15em}
input[type=file],input[type=image]{background-color:transparent;border:0;padding:0}
input[type=color]:where([data-nn-platform=ios],[data-nn-platform=ios] *){box-sizing:border-box;width:28px;height:28px;padding:3px;border:0;border-radius:50%}
input[type=color]::-webkit-color-swatch-wrapper{padding:2px}
input[type=color]::-webkit-color-swatch{border-radius:inherit}
input[type=color]:where([data-nn-platform=android],[data-nn-platform=android] *){box-sizing:border-box;width:50px;height:27px;background-color:ButtonFace;border-radius:2px}
input[type=color]:disabled:where([data-nn-platform=android],[data-nn-platform=android] *){border-color:rgba(118,118,118,.3)}
input[type=color]:where([data-nn-platform=android],[data-nn-platform=android] *)::-webkit-color-swatch-wrapper{padding:4px 2px}
input[type=color]:where([data-nn-platform=android],[data-nn-platform=android] *)::-webkit-color-swatch{border:1px solid #777;border-radius:0}
input[type=file]::file-selector-button{margin-inline-end:4px;padding:2px 7px;border:1px solid #767676;border-radius:2px;background-color:#efefef;color:#000}
video{object-fit:contain}
video::cue{color:#fff;background-color:rgba(0,0,0,.8);font-family:sans-serif}
audio{width:300px;height:54px}
audio:not([controls]){display:none!important}
source,track{display:none}
a:focus-visible:where([data-nn-platform=android],[data-nn-platform=android] *),area:focus-visible:where([data-nn-platform=android],[data-nn-platform=android] *),button:focus-visible:where([data-nn-platform=android],[data-nn-platform=android] *),summary:focus-visible:where([data-nn-platform=android],[data-nn-platform=android] *),input:focus-visible:where([data-nn-platform=android],[data-nn-platform=android] *),select:focus-visible:where([data-nn-platform=android],[data-nn-platform=android] *),textarea:focus-visible:where([data-nn-platform=android],[data-nn-platform=android] *),[tabindex]:focus-visible:where([data-nn-platform=android],[data-nn-platform=android] *),[contenteditable]:focus-visible:where([data-nn-platform=android],[data-nn-platform=android] *){outline:auto 1px #101010}
a:focus-visible:where([data-nn-platform=ios],[data-nn-platform=ios] *),button:focus-visible:where([data-nn-platform=ios],[data-nn-platform=ios] *),summary:focus-visible:where([data-nn-platform=ios],[data-nn-platform=ios] *),[tabindex]:focus-visible:where([data-nn-platform=ios],[data-nn-platform=ios] *),input[type=checkbox]:focus-visible:where([data-nn-platform=ios],[data-nn-platform=ios] *),input[type=radio]:focus-visible:where([data-nn-platform=ios],[data-nn-platform=ios] *),input[type=submit]:focus-visible:where([data-nn-platform=ios],[data-nn-platform=ios] *),input[type=button]:focus-visible:where([data-nn-platform=ios],[data-nn-platform=ios] *),input[type=reset]:focus-visible:where([data-nn-platform=ios],[data-nn-platform=ios] *){outline:auto 1px #007aff}
`;
// Chrome's view transition UA rules (CSS View Transitions 1 §"User Agent Stylesheet" and its dynamic per-name rules),
// for the native overlay's elements (selectors.ts VT_TAGS; Render/NNViewTransition, render/NNViewTransition.kt). The
// overlay's document root is `nn-vt-doc` (the page's root custom properties: `:root` vars reach the pseudo-elements, as
// they inherit from the html element); the engine sets each group's geometry as element-local vars: `--nn-vt-w/-h/-t`
// (its new border box: width, height, `translate(x, y)` in the viewport) and `--nn-vt-w0/-h0/-t0` (the old box).
// Marker classes: `-nn-vt-both` (old and new captured: the group animates from the old box, the images crossfade with
// plus-lighter in an isolated pair), `-nn-vt-resize` (the size changes: width and height animate too; otherwise only the
// transform, as React drops unchanged width/height keyframes).
export const UA_VT_CSS = `
nn-vt-doc{display:block;position:relative;width:100vw;height:100vh;pointer-events:auto}
nn-vt-root{display:block;position:absolute;inset:0}
nn-vt-group{display:block;position:absolute;top:0;left:0;width:var(--nn-vt-w);height:var(--nn-vt-h);transform:var(--nn-vt-t);animation-duration:.25s;animation-fill-mode:both}
nn-vt-group.-nn-vt-both{animation-name:-ua-view-transition-group-move}
nn-vt-group.-nn-vt-both.-nn-vt-resize{animation-name:-ua-view-transition-group-anim}
nn-vt-pair{display:block;position:absolute;inset:0;animation-duration:inherit;animation-fill-mode:inherit;animation-delay:inherit;animation-timing-function:inherit;animation-iteration-count:inherit;animation-direction:inherit;animation-play-state:inherit}
nn-vt-pair.-nn-vt-both{isolation:isolate}
nn-vt-old,nn-vt-new{display:block;position:absolute;top:0;left:0;width:100%;height:auto;animation-duration:inherit;animation-fill-mode:inherit;animation-delay:inherit;animation-timing-function:inherit;animation-iteration-count:inherit;animation-direction:inherit;animation-play-state:inherit}
nn-vt-old{animation-name:-ua-view-transition-fade-out}
nn-vt-new{animation-name:-ua-view-transition-fade-in}
nn-vt-old.-nn-vt-both{animation-name:-ua-view-transition-fade-out,-ua-mix-blend-mode-plus-lighter}
nn-vt-new.-nn-vt-both{animation-name:-ua-view-transition-fade-in,-ua-mix-blend-mode-plus-lighter}
@keyframes -ua-view-transition-group-anim{from{transform:var(--nn-vt-t0);width:var(--nn-vt-w0);height:var(--nn-vt-h0)}}
@keyframes -ua-view-transition-group-move{from{transform:var(--nn-vt-t0)}}
@keyframes -ua-view-transition-fade-out{to{opacity:0}}
@keyframes -ua-view-transition-fade-in{from{opacity:0}}
@keyframes -ua-mix-blend-mode-plus-lighter{from{mix-blend-mode:plus-lighter}to{mix-blend-mode:plus-lighter}}
`;

// The focus rings: Chrome's `:focus-visible { outline: auto 1px -webkit-focus-ring-color }` on Android (on the
// focusable elements only, so other elements' styles do not depend on their state: no restyle per touch; fields too,
// as Chrome rings a tapped field); Safari's accent-coloured ring on iOS, where a tapped field shows none (WebKit on iOS
// rings keyboard focus only): from DOM/NNFocus's :focus-visible. Written as plain selector lists: the UA sheet's
// `:is()` lists are not expanded (flatten.ts), and as `:is(…)` both rules were dropped (form-validity-focus).
// The modal dialog rule keeps `dialog:modal` next to Chrome's `dialog:-internal-dialog-in-top-layer` (`:in-top-layer`,
// set from starting-style on, dec02ba2): binaries built before it match only `:modal` and still adopt newer tables
// (NN_ABI 1, SPEC §15.4: OTA, a restarted server); with the new selector alone their modal dialogs lost the rule and sat
// at the viewport's top (ua-dialog-compat). Newer runtimes set both while a dialog is open, then only `:in-top-layer`.

/** Properties dropped without a warning: no native meaning (web-only). */
export const IGNORE_PROPS = new Set(['overlay', '-webkit-font-smoothing', '-moz-osx-font-smoothing', 'text-size-adjust', '-webkit-text-size-adjust', '-moz-tab-size', '-webkit-tap-highlight-color', '-webkit-appearance', 'resize', 'empty-cells', 'cursor', 'user-select', '-webkit-user-select', 'text-rendering', 'font-display', 'font-optical-sizing', 'speak', 'forced-color-adjust', 'print-color-adjust']);

export { KNOWN_PROPS } from './known-props.ts';

export const INHERITED = ['color', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'textAlign', 'textTransform', 'whiteSpace', 'visibility', 'pointerEvents', 'textShadow', 'textUnderlineOffset', 'accentColor', 'caretColor', 'borderCollapse', 'borderSpacingX', 'borderSpacingY', 'captionSide', 'fontVariantNumeric',
  'fontVariantLigatures', 'fontVariantCaps', 'fontVariantEastAsian', 'fontVariantPosition', 'fontFeatureSettings', 'fontKerning',
  'textEmphasisStyle', 'textEmphasisColor', 'textEmphasisPosition',
  'listStyleType', 'listStylePosition', 'textIndent', 'wordBreak', 'overflowWrap', 'hyphens', 'textWrapMode', 'textWrapStyle', 'quotes', 'wordSpacing', 'direction', 'interpolateSize',
  'fontSynthesisWeight', 'fontSynthesisStyle', 'fontSynthesisSmallCaps', 'fontVariationSettings', 'textDecorationSkipInk',
  'textFillColor',
  // SVG (SVG 2 §13 and the property index): all but stop-*, clip-path, mask and vector-effect
  'fill', 'stroke', 'fillOpacity', 'fillRule', 'strokeOpacity', 'strokeWidth', 'strokeLinecap', 'strokeLinejoin', 'strokeMiterlimit',
  'strokeDasharray', 'strokeDashoffset', 'clipRule', 'markerStart', 'markerMid', 'markerEnd', 'textAnchor', 'dominantBaseline', 'paintOrder',
  'colorInterpolationFilters', 'listStyleImage', 'tabSize', 'textAlignLast', 'textJustify',
  'colorScheme', 'scrollbarColor',
  'fontSizeAdjust', 'fontStretch', 'lineBreak', 'fontVariantAlternates', 'imageRendering', 'textIndentLines',
  'textUnderlinePosition', 'textAutospace', 'fontVariantEmoji', 'mathDepth'];

/** The style table keys the runtimes accept (NNProp.byName in ios/Runtime/Style/NNProp.swift and its Kotlin twin; a
 *  converter test checks the property names against both): a runtime template (`{"$css": …}`) under another key would
 *  be dropped there, so the converter warns about it instead. */
const PROP_KEYS = ['display', 'position', 'top', 'right', 'bottom', 'left', 'zIndex', 'boxSizing', 'overflowX', 'overflowY', 'flexDirection',
  'flexWrap', 'flexGrow', 'flexShrink', 'flexBasis', 'alignItems', 'alignSelf', 'alignContent', 'justifyContent', 'justifyItems', 'justifySelf',
  'rowGap', 'columnGap', 'gridTemplateColumns', 'gridTemplateRows', 'gridAutoColumns', 'gridAutoRows', 'gridAutoFlow', 'gridColumnStart',
  'gridColumnEnd', 'gridRowStart', 'gridRowEnd', 'width', 'height', 'minWidth', 'minHeight', 'maxWidth', 'maxHeight', 'aspectRatio', 'marginTop',
  'marginRight', 'marginBottom', 'marginLeft', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth',
  'borderBottomWidth', 'borderLeftWidth', 'borderTopStyle', 'borderRightStyle', 'borderBottomStyle', 'borderLeftStyle', 'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor',
  'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius', 'outlineWidth', 'outlineStyle', 'outlineColor',
  'outlineOffset', 'backgroundColor', 'backgroundImage', 'opacity', 'boxShadow', 'filter', 'backdropFilter', 'objectFit', 'objectPosition', 'visibility',
  'pointerEvents', 'backgroundSize', 'backgroundPosition', 'backgroundRepeat', 'backgroundClip', 'backgroundOrigin', 'maskImage', 'maskSize',
  'maskPosition', 'maskRepeat', 'maskOrigin', 'maskClip', 'transform', 'translate',
  'rotate', 'scale', 'transformOrigin', 'color', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing', 'textAlign',
  'textTransform', 'textDecorationLine', 'textDecorationColor', 'textDecorationStyle', 'textDecorationThickness', 'textUnderlineOffset',
  'textShadow', 'whiteSpace', 'textOverflow', 'numberOfLines', 'transitionProperty', 'transitionDuration', 'transitionDelay',
  'transitionTimingFunction', 'animationName', 'animationDuration', 'animationTimingFunction', 'animationDelay', 'animationIterationCount',
  'animationDirection', 'animationFillMode', 'animationPlayState', 'animationTimeline', 'animationRangeStart', 'animationRangeEnd',
  'scrollTimelineName', 'scrollTimelineAxis', 'timelineScope', 'viewTimelineName', 'viewTimelineAxis', 'viewTimelineInset', 'interpolateSize', 'contentVisibility', 'containIntrinsicHeight', 'appearance', 'accentColor', 'caretColor',
  'fieldSizing', 'borderCollapse', 'borderSpacingX', 'borderSpacingY', 'tableLayout', 'verticalAlign', 'captionSide', 'fontVariantNumeric',
  'fontVariantLigatures', 'fontVariantCaps', 'fontVariantEastAsian', 'fontVariantPosition', 'fontFeatureSettings', 'fontKerning',
  'textEmphasisStyle', 'textEmphasisColor', 'textEmphasisPosition',
  'scrollSnapType', 'scrollSnapAlign', 'scrollPaddingTop', 'scrollPaddingRight', 'scrollPaddingBottom', 'scrollPaddingLeft',
  'listStyleType', 'listStylePosition', 'content', 'textIndent', 'wordBreak', 'overflowWrap', 'hyphens', 'textWrapMode', 'textWrapStyle', 'quotes',
  'wordSpacing',
  'containerType', 'containerName', 'isolation', 'contain', 'direction', 'overflowClipMargin', 'counterReset', 'counterIncrement', 'counterSet',
  'fontSynthesisWeight', 'fontSynthesisStyle', 'fontSynthesisSmallCaps', 'fontVariationSettings', 'textDecorationSkipInk',
  'cornerTopLeftShape', 'cornerTopRightShape', 'cornerBottomRightShape', 'cornerBottomLeftShape',
  'borderImageSource', 'borderImageSlice', 'borderImageWidth', 'borderImageOutset', 'borderImageRepeat',
  'float', 'clear', 'marginTrim', 'order', 'listStyleImage',
  'perspective', 'perspectiveOrigin', 'transformStyle', 'backfaceVisibility', 'mixBlendMode', 'backgroundBlendMode', 'maskMode', 'maskComposite',
  'textFillColor', 'tabSize',
  'gridTemplateAreas', 'unicodeBidi',
  'scrollMarginTop', 'scrollMarginRight', 'scrollMarginBottom', 'scrollMarginLeft', 'scrollBehavior', 'scrollSnapStop', 'overscrollBehaviorX', 'overscrollBehaviorY', 'overflowAnchor',
  'textAlignLast', 'textJustify',
  'colorScheme', 'scrollbarWidth', 'scrollbarColor', 'webkitScrollbar', 'webkitScrollbarDisplay', 'webkitScrollbarThumb',
  'boxDecorationBreak',
  'willChange',
  'fontSizeAdjust', 'fontStretch', 'lineBreak', 'fontVariantAlternates',
  'containIntrinsicWidth',
  'contentLanguage', // set by the runtimes from `lang`, not by CSS
  'boxOrient',
  'viewTransitionName', 'viewTransitionClass', // view transitions (Render/NNViewTransition)
  'imageRendering', // CSS Images 3 §5.4: pictures scaled without smoothing (pixelated, crisp-edges)
  'transitionBehavior', // CSS Transitions 2 §2.5: allow-discrete (display, overlay)
  'textIndentLines', // text-indent's `hanging` (CSS Text 3 §8.1): which lines the indent applies to
  'textUnderlinePosition', 'textAutospace', 'fontVariantEmoji', 'mathDepth', // newer text properties (props.ts textKeyword)
  'backgroundAttachment', // CSS Backgrounds 3 §3.5: per layer, `fixed` (against the viewport) or `scroll`
  'touchAction', // Pointer Events 3 §11: the pans a touch on the box may start (NNTouchAction)
  // CSS Anchor Positioning 1 (styles/anchor.ts; the runtimes' NNAnchors)
  'anchorName', 'positionAnchor', 'anchorScope', 'positionArea', 'positionTryFallbacks', 'positionTryOrder', 'positionVisibility',
  'zoom', // CSS Viewport 1 §5: lengths scaled by the product of the ancestors' zooms (the runtimes' resolvers)
  // SVG painting, last in NNProp (computed styles keep them apart: NNComputedStyle.svg)
  'fill', 'stroke', 'fillOpacity', 'fillRule', 'strokeOpacity', 'strokeWidth', 'strokeLinecap', 'strokeLinejoin', 'strokeMiterlimit',
  'strokeDasharray', 'strokeDashoffset', 'stopColor', 'stopOpacity', 'clipPath', 'clipRule', 'mask', 'markerStart', 'markerMid', 'markerEnd',
  'textAnchor', 'dominantBaseline', 'vectorEffect', 'paintOrder',
  'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'maskType', 'transformBox', 'floodColor', 'floodOpacity', 'colorInterpolationFilters', 'lightingColor',
  'clip', // the legacy `clip` (CSS Masking 1 §8), after the SVG properties (kept with them: rare)
];
export const NATIVE_PROP_KEYS: readonly string[] = PROP_KEYS;
const LOGICAL = ['Inline', 'Block', 'InlineStart', 'InlineEnd', 'BlockStart', 'BlockEnd'];
const BORDER_SIDES = ['', 'Top', 'Right', 'Bottom', 'Left', ...LOGICAL];
export const RUNTIME_KEYS = new Set<string>([
  ...PROP_KEYS, 'margin', 'padding', 'borderWidth', 'borderStyle', 'borderColor', 'borderRadius', 'gap', 'overflow', 'scrollPadding', 'scrollMargin', 'inset', 'animation',
  'inlineSize', 'blockSize', 'lineClamp',
  ...['padding', 'margin', 'inset'].flatMap((k) => LOGICAL.map((side) => k + side)),
  ...BORDER_SIDES.filter(Boolean).map((side) => `border${side}Style`),
  ...LOGICAL.flatMap((side) => [`border${side}Width`, `border${side}Color`]),
  'borderStartStartRadius', 'borderStartEndRadius', 'borderEndStartRadius', 'borderEndEndRadius',
  'minInlineSize', 'maxInlineSize', 'minBlockSize', 'maxBlockSize', 'marker', 'WebkitLineClamp', 'WebkitBoxOrient', 'cssFloat',
  'cornerShape', 'cornerStartStartShape', 'cornerStartEndShape', 'cornerEndStartShape', 'cornerEndEndShape',
  // shorthands the runtime expands after substitution (NNCSSText.shorthandTargets)
  'background', 'outline', 'flex', 'gridColumn', 'gridRow', 'gridArea', 'borderSpacing', 'transition', 'font', 'textDecoration', ...BORDER_SIDES.map((side) => `border${side}`),
]);
