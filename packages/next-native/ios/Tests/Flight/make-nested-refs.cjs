// Writes fixtures/nested-refs.rsc: what production React (Next 16.4's compiled react-server-dom-webpack) writes when a
// client component gets a long list of groups and other client components get collections inside its items, as a
// grouped list page with a client filter does (`<Filter groups={groups}/>`, `<Card product={p}/>` per product of a
// group, `<Group products={g.products}/>`, `<Tags tags={p.tags}/>`). React writes each object once: a card's product is
// a path into an item of the filter's list ("$0:…:props:groups:<g>:products:<p>"), a group's products and a product's
// tags paths too. The list (260 groups, past FlightTreeBuilder.jsonListMinimum) is one the reader keeps as its JSON text;
// FlightChunkTable.deref builds it once, at the first path into it. Conformance compares the parse with the reference
// parser, golden.sh the Swift and Kotlin dumps. Deterministic: rerun to regenerate.
//   node --conditions react-server ios/Tests/Flight/make-nested-refs.cjs
// With arguments it writes the flight-refs-2 bench payloads instead (the review's nested-gen.cjs, byte for byte): <groups>
// groups of <per> products {id, name, price}, a client Card for every product, by reference or with the products
// written out (copies, so React writes them again):
//   node --conditions react-server ios/Tests/Flight/make-nested-refs.cjs <groups> <per> <out.rsc> byref|written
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
const h = React.createElement;

const bench = process.argv.length > 2;
const manifest = {};
// module ids as fixtures/ has them (the reference reads fixtures as dev payloads, whose ids are module paths); the bench
// payloads keep the review's short ids
const client = (file, name, short) => {
  const id = bench ? short : `[project]/app/${file} [app-client] (ecmascript)`;
  manifest[`${file.replace(/\.tsx$/, ".js")}#${name}`] = { id, chunks: [], name };
  return server.registerClientReference(() => {}, file.replace(/\.tsx$/, ".js"), name);
};
const Filter = client("filter.tsx", "Filter", "f");
const Card = client("card.tsx", "Card", "c");

let Page, file;
if (bench) {
  const [groupCount, per, out, mode] = [+process.argv[2], +process.argv[3], process.argv[4], process.argv[5]];
  const groups = Array.from({ length: groupCount }, (_, g) => ({
    id: g, name: "Group " + g, products: Array.from({ length: per }, (_, i) => ({ id: g * per + i, name: "Product " + i, price: 12.5 })),
  }));
  Page = () => h("main", null, h(Filter, { groups }),
    groups.flatMap((g) => g.products).map((p) => h(Card, { key: p.id, product: mode === "written" ? { ...p } : p })));
  file = out;
} else {
  const Group = client("group.tsx", "Group");
  const Tags = client("tags.tsx", "Tags");
  let next = 0;
  const groups = Array.from({ length: 260 }, (_, g) => ({
    id: g, name: `Group ${g}`, products: Array.from({ length: g % 4 }, () => {
      const i = next++;
      return { id: i, name: `Product ${i}`, price: 10 + (i % 7) / 4, tags: i % 3 ? ["sale", `t${i % 5}`] : [] };
    }),
  }));
  const shown = groups.filter((g) => g.id % 25 === 0 || g.id === 259);
  Page = () => h("main", null,
    h(Filter, { groups }),
    shown.flatMap((g) => g.products).map((p) => h(Card, { key: p.id, product: p })),
    [7, 255, 259].map((g) => h(Group, { key: g, products: groups[g].products })),
    [1, 2].map((i) => h(Tags, { key: i, tags: groups[1].products[0].tags, more: groups[259].products[i].tags })));
  file = path.join(__dirname, "fixtures/nested-refs.rsc");
}

const out = new PassThrough();
let text = "";
out.on("data", (d) => (text += d));
out.on("end", () => {
  fs.writeFileSync(file, text);
  console.log(`${file}: ${text.length} bytes, ${text.split("\n").length - 1} rows, ${(text.match(/:products:/g) || []).length} paths`);
});
server.renderToPipeableStream({ f: [[["", {}], [h(Page), {}, null, false, null], null, false]], S: false, b: "x" }, manifest).pipe(out);
