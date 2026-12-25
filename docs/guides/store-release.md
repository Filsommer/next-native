# Store build checks

[Read the guide](../pages/stores.md).

## Test a new OS

Start with the shipped app before rebuilding. Compare focus, system controls, keyboard and permission prompts. Inspect the exported archive for its extensions, entitlement values and privacy manifest. Confirm that the Android bundle uses the intended upload key.

Use HTTPS for a configured origin. Remove Android cleartext exceptions before `build android --release --aab` and unset `NN_TEST_HOOKS` before archiving iOS. Increase `build` for each upload. Verify production APNs entitlements on the exported app and test links against Play’s distribution certificate.
