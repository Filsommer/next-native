// @ui-sdk/react/label: a native <label>. Native label activation (both twins' NNForms) focuses or presses the control
// its `htmlFor` names or that it holds, as UI SDK's label does.
import { useId } from "react";
import { named, part } from "./utils.js";

function Label(props) {
  const { debug, ...rest } = props;
  const id = useId();
  return part("label", "label", rest, {}, { id });
}

named({ Label });
export { Label };
