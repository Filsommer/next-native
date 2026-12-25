// aria-hidden 1.2.6 dist/es2015/index.js getDefaultParent: the guard hands an element on (the target's document's body),
// which hideOthers walks: folded (natively it returns its no-op undo)
// expect-held:
var getDefaultParent = function (originalTarget) {
    if (typeof document === 'undefined') {
        return null;
    }
    var sampleTarget = Array.isArray(originalTarget) ? originalTarget[0] : originalTarget;
    return sampleTarget.ownerDocument.body;
};
export var hideOthers = function (originalTarget, parentNode) {
    var target = Array.from(Array.isArray(originalTarget) ? originalTarget : [originalTarget]);
    var activeParentNode = parentNode || getDefaultParent(originalTarget);
    if (!activeParentNode) {
        return function () { return null; };
    }
    return activeParentNode.querySelectorAll('[aria-live]'), target;
};
