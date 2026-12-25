// Writes fixtures/json-lists.rsc: a dev-style Flight payload whose user client component ("Catalog") gets long lists
// of plain data, the props FlightTreeBuilder keeps as JSON text (jsonListMinimum = 256 items: NNValue .tagged("JSON"),
// Kotlin NNValue.Tagged(JSON_TYPE)), next to lists that must stay values: 255 items, one item that is not plain data
// (a date, undefined, -0, an element), an outlined list ("$5", resolved later), and a long list in a built-in's props
// (next/link). Strings carry every JSON escape, raw and escaped non-ASCII, U+2028 and Flight's "$$" escape; numbers
// cover fractions, exponents, 2^53 + 1 and the extremes. The Flight harnesses (ios/Tests/Flight/main.swift,
// android/tests/kotlin/FlightTests.kt) check which props became text and what they read back as; conformance compares
// the parse with the reference parser, golden.sh the Swift and Kotlin dumps. Deterministic: rerun to regenerate.
//   node ios/Tests/Flight/make-json-lists.mjs
import fs from "node:fs";
import path from "node:path";

const names = [
  (i) => `plain ${i}`,
  (i) => `quote "q" ${i}`,
  () => "back\\slash",
  () => "tab\tnew\nline\rcr\bbs\fff",
  () => "ctl \u0001\u001f end",
  () => "é✨ ü",
  () => "emoji 😀",
  () => "line sep   para  ",
  () => "",
];
const numbers = [19.99, 0.1, -2.5, 1e21, 1e-7, 2.5e-3, 123456789012345678, 9007199254740993, 5e-324, 1.7976931348623157e308,
  1e15, 999999999999999, -1e-300, 0];
// JSON.stringify writes U+2028 raw and "😀" as UTF-8; a few items use the escaped forms instead (the reader must
// decode both): "\/", "😀", "é".
const product = (i) => ({
  id: i, slug: `p-${i}`, name: names[i % names.length](i), price: numbers[i % numbers.length], rating: (i % 10) / 2,
  tags: i % 3 ? ["a", "b"] : [], inStock: i % 2 === 0, note: null, dims: { w: i / 4, h: 2, "é": "ü", 'a"b': i % 7 },
});
const json = (v) => JSON.stringify(v);
let products = json(Array.from({ length: 300 }, (_, i) => product(i)));
// escaped forms in the source text, same values once read
products = products.replace('"p-11"', '"p\\/11"').replace('"emoji 😀"', '"emoji \\ud83d\\ude00"').replace('"é✨ ü"', '"\\u00e9✨ ü"');
// Flight's "$$" escape: the value is "$5 off" (a string starting with "$")
products = products.replace('"slug":"p-12"', () => '"slug":"$$5 off"'); // a function: "$$" is special in a replacement string
const longOf = (n, f) => json(Array.from({ length: n }, (_, i) => f(i)));
const withOne = (n, at, raw) => {
  const items = Array.from({ length: n }, (_, i) => json(i));
  items[at] = raw;
  return `[${items.join(",")}]`;
};
const props = [
  `"products":${products}`,
  `"ids":${longOf(256, (i) => i * 3)}`,                                       // exactly 256: text
  `"few":${longOf(255, (i) => `s${i}`)}`,                                      // 255: values
  `"matrix":${longOf(300, (i) => [i, i / 4, "s", i % 2 === 0, null, []])}`,   // arrays of plain data: text
  `"empties":${longOf(300, (i) => (i % 2 ? {} : []))}`,                        // text
  `"withDate":${withOne(300, 150, '"$D2026-01-02T03:04:05.000Z"')}`,            // a date: values
  `"withUndefined":${withOne(300, 7, '"$undefined"')}`,                         // undefined: values
  `"withNegZero":${withOne(300, 299, '"$-0"')}`,                                // -0: values
  `"withElement":${withOne(300, 0, '["$","b",null,{"children":"bold"}]')}`,     // an element: values
  `"outlined":"$5"`,                                                            // a list in another row: values
  `"short":[1,2,3]`, `"title":"Catalog"`, `"count":300`,
].join(",");
const link = `["$","$L3",null,{"href":"/x","prefetch":false,"data-ids":${longOf(300, (i) => i)},"children":"link"}]`;
const tree = `["$","main",null,{"children":[["$","$L2","c1",{${props}}],${link}]}]`;
const rows = [
  `1:"$Sreact.fragment"`,
  `2:I["[project]/app/catalog.tsx [app-client] (ecmascript)",["/c.js"],"Catalog"]`,
  `3:I["[project]/node_modules/next/dist/client/app-dir/link.js [app-client] (ecmascript)",[],""]`,
  `5:${longOf(300, (i) => ({ n: i }))}`,
  `0:{"f":[[["",{}],[${tree},{},null,false,null],null,false]],"q":"","i":true,"S":false,"h":null,"b":"development"}`,
];
const out = path.join(path.dirname(new URL(import.meta.url).pathname), "fixtures/json-lists.rsc");
fs.writeFileSync(out, rows.join("\n") + "\n");
console.log(`${out}: ${fs.statSync(out).size} bytes`);
