// embla-carousel-react in the islands bundle: Embla's hook over the native carousel (shims/embla.js). The real hook
// creates no carousel without a DOM (canUseDOM); this one does, on the island's viewport element. Options and plugins
// compare as embla-carousel-reactive-utils compares them (a change re-initialises the carousel).
import { useCallback, useEffect, useRef, useState } from "react";
import EmblaCarousel from "./embla.js";

const isRecord = (o) => Object.prototype.toString.call(o) === "[object Object]" || Array.isArray(o);
export function areOptionsEqual(a, b) {
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  if (JSON.stringify(Object.keys(a.breakpoints || {})) !== JSON.stringify(Object.keys(b.breakpoints || {}))) return false;
  return ka.every((k) => {
    const va = a[k], vb = b[k];
    if (typeof va === "function") return `${va}` === `${vb}`;
    if (!isRecord(va) || !isRecord(vb)) return va === vb;
    return areOptionsEqual(va, vb);
  });
}
const pluginOptions = (list) => list.concat().sort((a, b) => (a.name > b.name ? 1 : -1)).map((p) => p.options);
export function arePluginsEqual(a, b) {
  if (a.length !== b.length) return false;
  const oa = pluginOptions(a), ob = pluginOptions(b);
  return oa.every((o, i) => areOptionsEqual(o, ob[i]));
}

export default function useEmblaCarousel(options = {}, plugins = []) {
  const storedOptions = useRef(options);
  const storedPlugins = useRef(plugins);
  const [emblaApi, setEmblaApi] = useState();
  const [viewport, setViewport] = useState();
  const reInit = useCallback(() => { if (emblaApi) emblaApi.reInit(storedOptions.current, storedPlugins.current); }, [emblaApi]);
  useEffect(() => {
    if (areOptionsEqual(storedOptions.current, options)) return;
    storedOptions.current = options;
    reInit();
  }, [options, reInit]);
  useEffect(() => {
    if (arePluginsEqual(storedPlugins.current, plugins)) return;
    storedPlugins.current = plugins;
    reInit();
  }, [plugins, reInit]);
  useEffect(() => {
    if (!viewport) { setEmblaApi(undefined); return; }
    EmblaCarousel.globalOptions = useEmblaCarousel.globalOptions;
    const api = EmblaCarousel(viewport, storedOptions.current, storedPlugins.current);
    setEmblaApi(api);
    return () => api.destroy();
  }, [viewport, setEmblaApi]);
  return [setViewport, emblaApi];
}
useEmblaCarousel.globalOptions = undefined;
