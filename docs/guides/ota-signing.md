# Signing checks

[Read the guide](../pages/updates.md).

## One secret, two jobs

With a server configured and automatic generation enabled, check what happens when `updates.publicKeys` is omitted. An explicit `"publicKeys": []` skips automatic key setup. Test the signature and the continuity of Server Action IDs independently.

## Rolling back

Verify that clients reject older sequences, then accept the old code with a fresh rollback signature.

For a planned rotation run `npx next-native ota keygen`, ship both public keys and sign with `NN_OTA_SIGNING_KEY=<old>,<new>`. Order matters because the first key supplies the default Server Actions key. Retire the old key once older clients have upgraded. If it leaked, replace the binary’s trust list and rotate the derived action key too. Existing binaries still trust the leaked key.
