// @base-ui/react/separator (also Menu.Separator and Select.Separator: a section break).
import { renderPart } from "./utils.js";

export function Separator(props) {
  const { orientation = "horizontal", ...rest } = props;
  return renderPart("div", rest, { orientation }, {
    role: "separator", "aria-orientation": orientation, "data-orientation": orientation,
  });
}
