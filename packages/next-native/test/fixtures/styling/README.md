# Styling fixtures

Each directory overlays `shared/` to make an independent Next.js 16 App Router app.
The Server Component passes extracted class names to the same interactive client card.
The orange bar pulses. At 407 CSS px the button moves alongside the text. Switch the
system appearance to test dark mode. Hold Save to test the pressed color.

From the repository root, with the checkout dependencies installed, choose
`panda`, `uno`, `vanilla`, `linaria` or `pigment` and an unused local port.

```sh
lib=panda
port=18631
root=$PWD
fixture=$root/packages/next-native/test/fixtures/styling
app=$(mktemp -d)
cp -R "$fixture/shared/." "$fixture/$lib/." "$app/"
cd "$app"
npm install
npm run build
node "$root/packages/next-native/bin/next-native.mjs" check --json
npm start -- -H 127.0.0.1 -p "$port"
```

Open the root route in Chrome. The server logs `CARD` JSON from the client at
250, 650, 1050 and 1450 ms after mount and 100 ms after pointer down. Inspect
the rectangles alongside the computed values. Some native CSSOM properties
return empty strings even when their styles render.

For the same build on a simulator or emulator, use the repository's test IDs,
labels and device locks. Set `NEXT_NATIVE_SERVER_URL=http://localhost:$port`
for the CLI and pass `--skip-next-build` to reuse the web build. The Android
test config needs `android.cleartextHosts: ["localhost"]` and an adb reverse
for the port. Remove the reverse and uninstall the test apps afterwards.

See the comparison and setup links.
