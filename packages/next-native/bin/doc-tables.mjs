// Run with Node 24 from a checkout. Package results come from COMPAT.md,
// HTML rules from the compiler. Keep short descriptions here for the docs reader.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { ELEMENTS } from '../src/compiler/compat.ts';

const docs = new URL('../../../docs/', import.meta.url);
const code = name => '`' + name + '`';

// The first table is the fixed sample. Other checks in COMPAT cover different versions,
// interactions and devices. Keep those out of both the numerator and the denominator.
const [sample, otherChecks] = readFileSync(new URL('COMPAT.md', docs), 'utf8')
  .split('## Popular packages\n')[1].split('\n## ')[0].split('\n### Other package checks\n');
const names = text => [...text.matchAll(/`([@a-z][a-z0-9@._/-]*)`/g)].map(m => m[1]);
const group = heading => names(sample.split('\n').find(line => line.startsWith('| ' + heading + ' |')) ?? '');
const native = group('Native');
const web = group('In a WebView');
const failed = group('Does not work');
const unverified = group('Not verified');
const tested = [...native, ...web, ...failed, ...unverified];
if (tested.length !== 150 || new Set(tested).size !== 150) throw Error('Expected 150 distinct package results');
const count = native.length + web.length;
const [summary, scope] = sample.trim().split('\n\n');
if (!summary.includes(`**${count} of 150**`) || !summary.includes(`**${native.length}** ran natively and **${web.length}** used a WebView`)) {
  throw Error('Package totals in COMPAT disagree with the production sample');
}

function libraries() {
  const list = entries => entries.map(code).join(', ');
  const notes = sample.split('### Notes\n')[1]?.trim();
  if (!notes || names(notes).some(name => !tested.includes(name))) throw Error('Check the package notes');
  return [
    '## Packages we’ve tried',
    summary,
    scope,
    '### Native', list(native),
    '### In a WebView', list(web),
    '### Notes', notes,
    '### Does not work', list(failed),
    ...(unverified.length ? ['### Not verified', list(unverified)] : []),
    '### Not tried on a phone yet',
    ...otherChecks.split('\n').filter(row => row.includes('not run on a device')).flatMap(row => {
      const remaining = names(row.split('|')[1]).filter(name => !tested.includes(name));
      const mode = row.includes('| ✅ |') ? 'run natively' : 'need a WebView';
      return remaining.length ? ['`check` expects ' + list(remaining) + ' to ' + mode + '.'] : [];
    }),
  ].join('\n\n') + '\n';
}

const fixes = {
  iframe: 'Use a WebView, or link to the page.',
  canvas: 'Use a WebView. To resize photos, use the [Camera module](device-apis.md#take-a-photo).',
  math: 'Show formulas as SVG, or use a WebView.',
  embed: 'Use an image or video, or a WebView for documents.',
  map: 'Place links on top of the image.',
  template: 'Use a WebView for custom elements.',
  contentEditable: 'Use a `<textarea>`, or a WebView for rich text editors.',
};

function limits() {
  return '## HTML\n\n' + table([['Doesn’t work natively', 'Instead'], ...ELEMENTS.map(({ tags, attr, status }) => {
    const fix = fixes[attr ?? tags[0]];
    if (!fix || status !== 'unsupported') throw Error('Review native HTML rules');
    return [(attr ? [attr] : tags.map(tag => '<' + tag + '>')).map(code).join(', '), fix];
  })]) + '\n';
}

function table([headers, ...rows]) {
  return [headers, ['---', '---'], ...rows].map(row => '| ' + row.join(' | ') + ' |').join('\n');
}

export function section(name) {
  return name === 'limits' ? limits() : libraries();
}

if (import.meta.main) {
  for (const [name, range] of [['libraries', /^## Packages we’ve tried\n[^]*/m], ['limits', /^## HTML\n[^]*?\n(?=\n## )/m]]) {
    const file = new URL('pages/' + name + '.md', docs);
    const text = readFileSync(file, 'utf8');
    if (!range.test(text)) throw Error('Missing the generated section in ' + name);
    writeFileSync(file, text.replace(range, () => section(name)));
  }
  const readmes = [
    ['../README.md', 'docs/pages/libraries.md'],
    ['../packages/next-native/README.md', '../../docs/pages/libraries.md'],
  ];
  const overlay = '../scripts/public-export/overlay/framework/README.md';
  if (existsSync(new URL(overlay, docs))) readmes.push([overlay, 'docs/pages/libraries.md']);
  for (const [file, link] of readmes) {
    const url = new URL(file, docs);
    const text = readFileSync(url, 'utf8');
    const range = /^## React libraries\n[^]*?(?=^## )/m;
    if (!range.test(text)) throw Error('Missing React libraries in ' + file);
    writeFileSync(url, text.replace(range, () =>
      `## React libraries\n\n${summary}\n\nWe tested one interaction per package. See the [production library checks](${link}) for the full list and limitations.\n\n`));
  }
}
