// @ui-sdk/react/progress: a task's progress (role progressbar, aria-valuenow / -valuetext; --progress-value is its
// percent; a null value is indeterminate), with data-indeterminate / data-progressing / data-complete on every part,
// styled by the app's CSS: the indicator is placed from the track's start, as wide as the value (inline styles, as UI
// SDK's); ProgressLabel names it, ProgressValue shows the formatted value (Intl, a percent by default).
import { gaugeParts } from "./controls-utils.js";
import { named } from "./utils.js";

const g = gaugeParts("progress", "progressbar", true);
const { Root: Progress, Track: ProgressTrack, Indicator: ProgressIndicator, Label: ProgressLabel, Value: ProgressValue } = g;

named({ Progress, ProgressIndicator, ProgressLabel, ProgressTrack, ProgressValue });
export { Progress, ProgressIndicator, ProgressLabel, ProgressTrack, ProgressValue };
