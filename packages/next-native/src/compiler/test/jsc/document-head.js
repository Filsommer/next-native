// The page's head for client code (web/document.js): native keeps the head's elements
// inert and answers formOp "head" with them (NNHeadItem.json); the harness's head is what __test.setHead set, and
// "setTitle" changes its first <title> as NNHeadItem.settingTitle does. Chrome 157's answers are the expected values.
var HEAD = {
  head: [
    { tag: "meta", attrs: { charset: "utf-8" }, text: "" },
    { tag: "meta", attrs: { name: "viewport", content: "width=device-width, initial-scale=1" }, text: "" },
    { tag: "title", attrs: {}, text: "  Home \n  page " },
    { tag: "meta", attrs: { name: "description", content: "The home page" }, text: "" },
    { tag: "link", attrs: { rel: "canonical", href: "/home" }, text: "" },
    { tag: "script", attrs: { id: "boot", src: "/b.js", async: "" }, text: "" },
  ],
  body: [
    { tag: "meta", attrs: { name: "robots", content: "noindex" }, text: "" },
    { tag: "style", attrs: {}, text: ".a{color:red}" },
  ],
};
globalThis.__scenario = [
  {
    name: "no head (a page before its payload): nothing, as an empty document",
    run() {
      nn.check(__nnDocument.title === "", "document.title is empty: " + JSON.stringify(__nnDocument.title));
      nn.check(__nnDocument.querySelector('meta[name="description"]') === null, "no description meta");
      nn.check(__nnDocument.head.children.length === 0 && __nnDocument.head.firstElementChild === null, "document.head has no children");
      nn.check(__nnDocument.querySelectorAll("meta").length === 0, "querySelectorAll finds nothing");
    },
  },
  {
    name: "the head's elements: title, queries, attributes, parents",
    run() {
      __test.setHead(JSON.stringify(HEAD));
      nn.check(__nnDocument.title === "Home page", "document.title: the first <title>, white space stripped and collapsed: " + JSON.stringify(__nnDocument.title));
      var d = __nnDocument.querySelector('meta[name="description"]');
      nn.check(d && d.getAttribute("content") === "The home page" && d.content === "The home page" && d.name === "description", "meta[name=description]'s content");
      nn.check(d.tagName === "META" && d.nodeName === "META" && d.localName === "meta" && d.nodeType === 1, "its tag names");
      nn.check(d.parentElement === __nnDocument.head && __nnDocument.head.contains(d), "its parent is document.head");
      nn.check(__nnDocument.head.children.length === 6 && __nnDocument.head.childElementCount === 6 && __nnDocument.head.firstElementChild.getAttribute("charset") === "utf-8",
        "document.head.children: the head's 6 elements in order");
      nn.check(__nnDocument.head.querySelector("link[rel=canonical]").getAttribute("href") === "/home", "head.querySelector(link[rel=canonical])");
      nn.check(/^https?:\/\/.*\/home$/.test(__nnDocument.head.querySelector("link[rel=canonical]").href), "link.href is absolute: " + __nnDocument.head.querySelector("link[rel=canonical]").href);
      nn.check(__nnDocument.querySelectorAll("meta").length === 4 && __nnDocument.head.querySelectorAll("meta").length === 3,
        "querySelectorAll(meta): the head's 3 and the one in <body>; head.querySelectorAll only the head's");
      nn.check(__nnDocument.querySelectorAll("head > meta").length === 3 && __nnDocument.querySelectorAll("body meta").length === 1, "head > meta / body meta");
      nn.check(__nnDocument.querySelector('meta[name="robots"]').getAttribute("content") === "noindex", "a meta Chrome keeps in <body> (metadata streamed after the shell)");
      nn.check(__nnDocument.querySelector("style").textContent === ".a{color:red}", "an inline <style>'s text");
      nn.check(__nnDocument.getElementById("boot") && __nnDocument.getElementById("boot").getAttribute("src") === "/b.js" && __nnDocument.querySelector("#boot").hasAttribute("async"),
        "getElementById / querySelector(#id) find a head element");
      nn.check(__nnDocument.head.getElementsByTagName("meta").length === 3, "head.getElementsByTagName");
      nn.check(d.matches("meta[name^=desc]") && d.closest("head") === __nnDocument.head, "matches / closest");
      var threw = null;
      try { __nnDocument.head.appendChild({}); } catch (e) { threw = e; }
      nn.check(threw instanceof ReferenceError, "adding to document.head needs a DOM: " + threw);
    },
  },
  {
    name: "document.title = …: the first <title>'s text; a new one in the head when there is none",
    run() {
      __test.formOps();
      __nnDocument.title = "Settings";
      nn.check(__nnDocument.title === "Settings" && __test.formOps().join() === 'setTitle "Settings"', "set: native's title changes");
      nn.check(__nnDocument.querySelectorAll("title").length === 1, "still one <title>");
      __test.setHead(JSON.stringify({ head: [], body: [{ tag: "title", attrs: {}, text: "streamed" }] }));
      nn.check(__nnDocument.title === "streamed" && __nnDocument.head.querySelector("title") === null, "a <title> in <body> (streamed metadata) is the document's title");
      __test.setHead(JSON.stringify({ head: [], body: [] }));
      __nnDocument.title = "Made";
      nn.check(__nnDocument.title === "Made" && __nnDocument.head.querySelector("title").textContent === "Made", "without one, a <title> is added to the head");
    },
  },
];
