# Android runtime

The shell uses Kotlin and Android Views. `scripts/build-direct.mjs` builds it with
the Kotlin compiler, Android build tools and the NDK. Run the host JVM checks
with `bash tests/run.sh` from this directory.

Not here yet: a few `fetch` methods that Android's `HttpURLConnection` refuses, such as WebDAV's `PROPFIND`.

See the [runtime overview](../../../docs/pages/how-it-works.md) and
[platform limits](../../../docs/pages/limits.md).
