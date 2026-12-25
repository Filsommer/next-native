import path from "node:path";
import { withNextNative } from "@next-native/core/next";

export default withNextNative({
  output: "export",
  devIndicators: false,
  turbopack: { root: path.join(__dirname, "../..") }
});
