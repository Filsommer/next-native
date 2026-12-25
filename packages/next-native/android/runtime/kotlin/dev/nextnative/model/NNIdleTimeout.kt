package dev.nextnative.model

import java.net.HttpURLConnection

/** The timeouts of a request a page waits on (fetch(), route payloads, Server Actions, images, web islands' assets), as
 *  Chrome's: none between body bytes nor before the response (a model that thinks for minutes between tokens, a
 *  Suspense boundary or a Server Action that answers late, an image whose bytes pause), and connecting bounded only by
 *  TCP, as Chrome's sockets (the kernel's SYN retries: ~127 s on Android; an emulator's host decides there). A refused
 *  or unreachable connection still fails at once, a dropped one ends the read (EOFException, a reset); a cut payload is
 *  Flight's. iOS: NNWebFetch.noIdleTimeout (fetch-idle-timeout, android-nav-leftovers). */
fun HttpURLConnection.waitLikeChrome() {
    connectTimeout = 0
    readTimeout = 0
}
