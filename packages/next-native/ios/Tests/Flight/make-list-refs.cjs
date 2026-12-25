// Writes fixtures/list-refs.rsc: what production React (Next 16.4's compiled react-server-dom-webpack) writes when a
// client component gets a long list and other client components get its items, as a list page with a client filter and
// client cards does (`<Filter products={all}/>`, `<Card product={p}/>` per product). React writes each object once:
// every card's product is a path into the filter's list ("$0:f:0:1:0:props:children:0:props:products:<n>"), and a
// tags list given apart a path into an item ("…:products:<n>:tags"). The list (300 plain objects, past
// FlightTreeBuilder.jsonListMinimum) is one the reader keeps as its JSON text; FlightChunkTable.deref builds it once, at
// the first path into it (make-nested-refs.cjs: paths into collections inside its items). Conformance compares the parse
// with the reference parser, golden.sh the Swift and Kotlin dumps. Deterministic: rerun to regenerate.
//   node --conditions react-server ios/Tests/Flight/make-list-refs.cjs
process.env.NODE_ENV = "production";
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const { PassThrough } = require("node:stream");

const compiled = path.join(path.dirname(require.resolve("next/package.json")), "dist/compiled");
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) { // the server build resolves React with the react-server condition
  if (request === "react" || request === "next/dist/compiled/react") return path.join(compiled, "react/react.react-server.js");
  if (request === "react-dom") return path.join(compiled, "react-dom/react-dom.react-server.js");
  return resolve.call(this, request, ...rest);
};
const React = require(path.join(compiled, "react/react.react-server.js"));
const server = require(path.join(compiled, "react-server-dom-webpack/cjs/react-server-dom-webpack-server.node.production.js"));

const client = (file, name, id) => [server.registerClientReference(() => {}, file, name), { [`${file}#${name}`]: { id, chunks: [], name } }];
// module ids as fixtures/ has them (the reference reads fixtures as dev payloads, whose ids are module paths)
const id = (file) => `[project]/app/${file} [app-client] (ecmascript)`;
const [Filter, filterEntry] = client("filter.tsx", "Filter", id("filter.tsx"));
const [Card, cardEntry] = client("card.tsx", "Card", id("card.tsx"));
const [Tags, tagsEntry] = client("tags.tsx", "Tags", id("tags.tsx"));
const manifest = { ...filterEntry, ...cardEntry, ...tagsEntry };

const products = Array.from({ length: 300 }, (_, i) => ({
  id: i, name: `Product ${i}`, price: 10 + (i % 7) / 4, tags: i % 3 ? ["sale", `t${i % 5}`] : [], dims: { w: i % 4, h: 2 },
}));
const h = React.createElement;
function Page() {
  return h("main", null,
    h(Filter, { products }),
    products.map((p) => h(Card, { key: p.id, product: p })),
    [7, 8, 299].map((i) => h(Tags, { key: i, tags: products[i].tags, dims: products[i].dims })));
}

const out = new PassThrough();
let text = "";
out.on("data", (d) => (text += d));
out.on("end", () => {
  const file = path.join(__dirname, "fixtures/list-refs.rsc");
  fs.writeFileSync(file, text);
  console.log(`${file}: ${text.length} bytes, ${text.split("\n").length - 1} rows`);
});
server.renderToPipeableStream({ f: [[["", {}], [h(Page), {}, null, false, null], null, false]], S: false, b: "x" }, manifest).pipe(out);
