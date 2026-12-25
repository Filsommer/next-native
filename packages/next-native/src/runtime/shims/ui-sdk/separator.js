// @ui-sdk/react/separator: a line between groups of content, styled by the app's CSS (data-orientation); `decorative`
// takes it out of the accessibility tree (role none).
import { named, part } from "./utils.js";

function Separator(props) {
  const { orientation: o, decorative = false, debug, ...rest } = props;
  const orientation = o === "vertical" ? "vertical" : "horizontal";
  return part("div", "separator", rest, { orientation }, {
    role: decorative ? "none" : "separator", "aria-orientation": decorative ? undefined : orientation,
    "data-orientation": orientation,
  });
}

named({ Separator });
export { Separator };
