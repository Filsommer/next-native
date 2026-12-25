// The event props of host elements: React DOM's registry (its registrationNameDependencies, react-dom 19: these events and
// their Capture forms; host-config.test.ts compares the set with the installed react-dom's), next-native's own native
// events (what ios / android dispatch beyond React's events: shims' drawers, toasts, Motion drags, media, layout
// animations; the test reads native's dispatch sites), and the React events native never fires (NEVER_FIRED: dev warns
// for them, `next-native check` lists them; the test keeps the table equal to the registry minus what native and JS fire).
// No imports: host-config.js, dev/event-props.js and the compiler's check read it. POSSIBLE_EVENT_NAMES and NEVER_FIRED are
// pure: a release bundle (which reads only the two sets) carries neither (event-props.test.ts).
const REACT_EVENTS = ("Abort AuxClick BeforeToggle Cancel CanPlay CanPlayThrough Click Close ContextMenu Copy Cut Drag DragEnd DragEnter "
  + "DragExit DragLeave DragOver DragStart Drop DurationChange Emptied Encrypted Ended Error FullscreenChange FullscreenError "
  + "GotPointerCapture Input Invalid KeyDown KeyPress KeyUp Load LoadedData LoadedMetadata LoadStart LostPointerCapture MouseDown "
  + "MouseMove MouseOut MouseOver MouseUp Paste Pause Play Playing PointerCancel PointerDown PointerMove PointerOut PointerOver "
  + "PointerUp Progress RateChange Reset Resize Seeked Seeking Stalled Submit Suspend TimeUpdate TouchCancel TouchEnd TouchStart "
  + "VolumeChange Scroll Toggle TouchMove Waiting Wheel ScrollEnd AnimationEnd AnimationIteration AnimationStart DoubleClick Focus "
  + "Blur TransitionRun TransitionStart TransitionCancel TransitionEnd Change Select "
  + "BeforeInput CompositionEnd CompositionStart CompositionUpdate").split(" ");
// (enter / leave: React's direct events, without a Capture form)
const DIRECT = ["onMouseEnter", "onMouseLeave", "onPointerEnter", "onPointerLeave"];
export const REACT_EVENT_PROPS = new Set([...REACT_EVENTS.flatMap((e) => ["on" + e, "on" + e + "Capture"]), ...DIRECT]);
export const NATIVE_EVENT_PROPS = new Set(("AnimationsEnd Closed Command Dismiss Fullscreenchange LayoutAnimationComplete LayoutAnimationStart "
  + "LayoutExitComplete MotionDirectionLock MotionDrag MotionDragEnd MotionDragSettle MotionDragStart NnCueChange NnLottie OpenChange "
  + "Opened Refresh SnapPointChange ToastClosed ToastInteract ToastSwipe ToastTap TouchMoveActive ValueChange ValueCommitted WebCall")
  .split(" ").map((e) => "on" + e));

/** React DOM's `possibleRegistrationNames`: a lowercased event prop → its registered name (`ondblclick` → onDoubleClick). */
export const POSSIBLE_EVENT_NAMES = /* @__PURE__ */ (() => new Map([...REACT_EVENT_PROPS].map((k) => [k.toLowerCase(), k]).concat([["ondblclick", "onDoubleClick"]])))();

// The React events native never fires (both twins; the rest are a touch's pointer / touch / mouse compatibility events
// and click, focus, keydown / keyup, form and toggle events, scroll, an <img>'s load / error and the player's media
// events): why, per group. Their handlers stay in JS and never run.
const GAPS = [
  ["Drag DragEnd DragEnter DragExit DragLeave DragOver DragStart Drop", "HTML drag and drop does not exist natively (a touch sends pointer and touch events: onPointerDown / onPointerMove, or Motion's drag)"],
  ["Copy Cut Paste", "native text fields send no clipboard events"],
  ["AuxClick ContextMenu DoubleClick Wheel", "a touch sends pointer and touch events, mouseover / mouseenter / mousemove / mousedown / mouseup and click, not this one"],
  ["KeyPress BeforeInput CompositionStart CompositionUpdate CompositionEnd Select", "native text fields send keydown / keyup, input and change, not this one"],
  ["AnimationStart AnimationIteration TransitionRun TransitionStart TransitionCancel", "native CSS animations and transitions send only end events"],
  ["ScrollEnd", "a scroller sends scroll, not scrollend"],
  ["Abort Encrypted FullscreenError Progress Resize Stalled Suspend Waiting", "the native player sends loadstart, durationchange, loadedmetadata, loadeddata, canplay(through), play(ing), pause, timeupdate, seeking, seeked, ended, volumechange, ratechange, emptied and error, not this one"],
];
/** A React event prop native never fires → why. */
export const NEVER_FIRED = /* @__PURE__ */ (() => new Map(GAPS.flatMap(([names, why]) => names.split(" ").flatMap((e) => [["on" + e, why], ["on" + e + "Capture", why]]))))();
