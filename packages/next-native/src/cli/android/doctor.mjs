// Run the synchronous SDK, JDK and Gradle cache scan off doctor's event loop.
import { findToolchain, KOTLINC_HINT } from '../../../android/scripts/toolchain.mjs';

console.log(JSON.stringify({ tc: findToolchain(), KOTLINC_HINT }));
