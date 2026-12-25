import path from "node:path";
import { withNextNative } from "@next-native/core/next";

export default withNextNative({
  output: "export",
  turbopack: { root: path.join(__dirname, "../..") },
});
