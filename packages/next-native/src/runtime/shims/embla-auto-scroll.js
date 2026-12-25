// embla-carousel-auto-scroll in the islands bundle: the plugin's API and options (direction, speed, startDelay,
// playOnInit, stopOnInteraction, stopOnMouseEnter, stopOnFocusIn, rootNode, active, breakpoints) over the native
// carousel's drift (shims/embla.js nnDrift): native moves the offset `speed` px per 1/60 s each frame (a loop's
// re-tiling makes it a marquee) and pauses on a touch itself, the frame the finger lands; JS stops (or, with
// stopOnInteraction false, plays again once the carousel settles after the finger left) as the plugin does. Without a
// loop the drift ends at the last snap, and the plugin stops.
const defaultOptions = { direction: "forward", speed: 2, startDelay: 1000, active: true, breakpoints: {}, playOnInit: true,
  stopOnFocusIn: true, stopOnInteraction: true, stopOnMouseEnter: false, rootNode: null };

export default function AutoScroll(userOptions = {}) {
  let options, emblaApi, destroyed, startDelay, timerId = 0, active = false, mouseIsOver = false;
  function init(api, { mergeOptions, optionsAtMedia }) {
    emblaApi = api;
    options = optionsAtMedia(mergeOptions(mergeOptions(defaultOptions, AutoScroll.globalOptions), userOptions));
    if (emblaApi.scrollSnapList().length <= 1) return;
    startDelay = options.startDelay;
    destroyed = false;
    const { eventStore, options: { watchDrag } } = emblaApi.internalEngine();
    const root = (options.rootNode && options.rootNode(emblaApi.rootNode())) || emblaApi.rootNode();
    if (watchDrag) emblaApi.on("pointerDown", pointerDown);
    if (watchDrag && !options.stopOnInteraction) emblaApi.on("pointerUp", pointerUp);
    if (options.stopOnMouseEnter) eventStore.add(root, "mouseenter", mouseEnter);
    if (options.stopOnMouseEnter && !options.stopOnInteraction) eventStore.add(root, "mouseleave", mouseLeave);
    emblaApi.on("settle", atEnd);
    if (options.playOnInit) start();
  }
  function destroy() {
    emblaApi.off("pointerDown", pointerDown).off("pointerUp", pointerUp).off("settle", settle).off("settle", atEnd);
    stop_();
    destroyed = true;
    active = false;
  }
  function start() {
    if (destroyed || active) return;
    emblaApi.emit("autoScroll:play");
    timerId = setTimeout(() => emblaApi.nnDrift((options.direction === "forward" ? 1 : -1) * options.speed), startDelay);
    active = true;
  }
  function stop_() {
    if (destroyed || !active) return;
    emblaApi.emit("autoScroll:stop");
    clearTimeout(timerId);
    timerId = 0;
    emblaApi.nnDrift(0);
    active = false;
  }
  // a drift that reached the end of a carousel without a loop
  function atEnd() {
    if (!active || emblaApi.internalEngine().loop) return;
    if (options.direction === "forward" ? !emblaApi.canScrollNext() : !emblaApi.canScrollPrev()) stop_();
  }
  const pointerDown = () => { if (!mouseIsOver) stop_(); };
  const pointerUp = () => { if (!mouseIsOver) emblaApi.on("settle", settle); };
  const mouseEnter = () => { mouseIsOver = true; stop_(); };
  const mouseLeave = () => { mouseIsOver = false; start(); };
  function settle() { emblaApi.off("settle", settle); start(); }
  const self = {
    name: "autoScroll", options: userOptions, init, destroy,
    play(delay) { if (delay !== undefined) startDelay = delay; start(); },
    stop() { if (active) stop_(); },
    reset() { if (active) { stop_(); emblaApi.on("settle", settle); } },
    isPlaying: () => active,
  };
  return self;
}
AutoScroll.globalOptions = undefined;
