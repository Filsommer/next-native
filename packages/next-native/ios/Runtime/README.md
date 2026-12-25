# iOS runtime

The Swift runtime uses UIKit and the Yoga C API. `Flight/` reads Server Component
payloads, `DOM/` lays out elements and `Render/` draws each screen. `Navigation/`
handles the route stack. The host for web islands lives in `WebIslands/`.

See the [runtime overview](../../../../docs/pages/how-it-works.md) and
[platform limits](../../../../docs/pages/limits.md).
