// engine.io-client 6.6 build/esm/transports/polling-xhr.js: a global islands lack, called only after its own feature
// test (`typeof attachEvent === "function"`), is no veto; the module's other tests (no document use) answered too
// expect-held: true,true,true
export class Request {
    _create() {
        if (typeof document !== "undefined") {
            this._index = Request.requestsCount++;
            Request.requests[this._index] = this;
        }
    }
    _cleanup() {
        if (typeof document !== "undefined") {
            delete Request.requests[this._index];
        }
    }
}
Request.requestsCount = 0;
Request.requests = {};
if (typeof document !== "undefined") {
    // @ts-ignore
    if (typeof attachEvent === "function") {
        // @ts-ignore
        attachEvent("onunload", unloadHandler);
    }
    else if (typeof addEventListener === "function") {
        const terminationEvent = "onpagehide" in globalThis ? "pagehide" : "unload";
        addEventListener(terminationEvent, unloadHandler, false);
    }
}
function unloadHandler() {
    for (let i in Request.requests) {
        if (Request.requests.hasOwnProperty(i)) {
            Request.requests[i].abort();
        }
    }
}
