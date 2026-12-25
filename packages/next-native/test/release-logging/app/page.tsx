import { NativeLogger } from "./native-logger";
import { WebLogger } from "./web-logger";

// Every console level of a native island and of a web island, each with a secret (scripts/release-logging-check.sh
// reads the release app's system log for them)
export default function Page() {
  return (
    <main>
      <h1>Release logging</h1>
      <NativeLogger />
      <WebLogger />
    </main>
  );
}
