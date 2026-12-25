// next/image for islands and web islands: an `img` host element with the props Next's own getImageProps gives it in
// the browser (the app's `next`: srcSet and sizes for the optimizer or the app's images.loaderFile, fill, quality,
// placeholder), with the app's images config (`process.env.__NEXT_IMAGE_OPTS`, inlined as Next does). Native picks the
// srcset candidate Chrome would (NNImageSource) and reads an optimizer URL of a bundled public/ file from the bundle.
// A device-local picture (a native module's `file://` photo, any src that is neither root-relative nor http(s)) is
// shown as it is: the server's optimizer cannot reach it.
// Next's own Image keeps two states over getImageProps' props, kept here: its `placeholder` (a blur or a data: picture
// behind it) goes once the picture loaded or failed, and its alt text shows once it failed (`color: transparent` goes);
// `onLoad` / `onLoadingComplete` run at the img's `load` (getImageProps drops them; ios/android NNImageEvents fire it).
import { createElement, useState } from "react";
import { getImageProps as nextImageProps } from "next-native:image-props";

const local = (src) => typeof src === "string" && !src.startsWith("/") && !/^https?:/i.test(src);
const PLACEHOLDER = ["backgroundImage", "backgroundSize", "backgroundPosition", "backgroundRepeat"];

export function getImageProps(props) {
  return nextImageProps(local(props.src) ? { ...props, unoptimized: true } : props);
}

export default function Image(props) {
  const [blurComplete, setBlurComplete] = useState(false);
  const [showAltText, setShowAltText] = useState(false);
  const { onLoad, onLoadingComplete, onError, placeholder } = props;
  const img = { ...getImageProps(props).props };
  if ((blurComplete || showAltText) && img.style) img.style = Object.fromEntries(Object.entries(img.style).filter(([k]) => !PLACEHOLDER.includes(k)));
  if (showAltText && img.style && !(props.style && props.style.color)) { const { color, ...rest } = img.style; img.style = rest; }
  const blur = placeholder && placeholder !== "empty";
  if (onLoad || onLoadingComplete || blur) {
    img.onLoad = (e) => {
      if (blur) setBlurComplete(true);
      if (onLoad) onLoad(e);
      if (onLoadingComplete) onLoadingComplete(e.currentTarget);
    };
  }
  img.onError = (e) => {
    setShowAltText(true);
    if (blur) setBlurComplete(true);
    if (onError) onError(e);
  };
  return createElement("img", img);
}
export { Image };

// given to a web island (web-proxy.js): the `img` it renders there
Image.$nnWebHost = (props) => ({ tag: "img", props: getImageProps(props).props });
