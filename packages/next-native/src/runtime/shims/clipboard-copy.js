// `clipboard-copy` in the islands bundle (base-ui's and MUI's docs code blocks, many copy buttons): the library tries
// navigator.clipboard and falls back to a selected <span> and execCommand("copy"), which made every module that imports
// it a web island; natively the text goes to the pasteboard (navigator.clipboard), as copy-to-clipboard's shim.
module.exports = function clipboardCopy(text) {
  return globalThis.navigator.clipboard.writeText(String(text));
};
