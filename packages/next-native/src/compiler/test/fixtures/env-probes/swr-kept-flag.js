// swr 2.5 dist/config-context-*.mjs: an exported module-level flag compared with a string constant, tested in the module;
// a kept document-lite value (isVisible)
// expect-held: true,true,true
const STR_UNDEFINED = 'undefined';
const isDocumentDefined = typeof document != STR_UNDEFINED;
const isVisible = ()=>{
    const visibilityState = isDocumentDefined && document.visibilityState;
    return visibilityState === undefined || visibilityState !== 'hidden';
};
const initFocus = (callback)=>{
    if (isDocumentDefined) {
        document.addEventListener('visibilitychange', callback);
    }
    return ()=>{
        if (isDocumentDefined) {
            document.removeEventListener('visibilitychange', callback);
        }
    };
};
export { isVisible, initFocus, isDocumentDefined as z };
