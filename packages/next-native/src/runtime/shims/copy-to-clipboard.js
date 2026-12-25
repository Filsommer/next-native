// `copy-to-clipboard` in the islands bundle (react-use's useCopyToClipboard, react-copy-to-clipboard): the library
// selects a DOM range and runs execCommand("copy"); natively the text goes to the pasteboard (navigator.clipboard).
module.exports = function copy(text, options) {
  globalThis.navigator.clipboard.writeText(String(text));
  if (options && typeof options.onCopy === "function") options.onCopy(null);
  return true;
};
