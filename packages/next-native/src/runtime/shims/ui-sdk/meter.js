// @ui-sdk/react/meter: a reading within a range (role meter, aria-valuenow / -valuetext; --meter-value is its
// percent), styled by the app's CSS: the indicator is placed from the track's start, as wide as the value (inline
// styles, as UI SDK's); MeterLabel names it, MeterValue shows the formatted value (Intl, a percent by default).
import { gaugeParts } from "./controls-utils.js";
import { named } from "./utils.js";

const g = gaugeParts("meter", "meter", false);
const { Root: Meter, Track: MeterTrack, Indicator: MeterIndicator, Label: MeterLabel, Value: MeterValue } = g;

named({ Meter, MeterIndicator, MeterLabel, MeterTrack, MeterValue });
export { Meter, MeterIndicator, MeterLabel, MeterTrack, MeterValue };
