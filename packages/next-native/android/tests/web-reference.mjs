#!/usr/bin/env node
// The web reference for Android rendering checks ( A.3, lead decision: headless Chromium via
// Playwright, not Chrome on the shared emulator): a page of `next start` at the emulator's CSS viewport (Pixel 9 Pro:
// 427 × 952 CSS px at 3×) with Android's fonts standing in for the desktop ones Chrome on Android never has (Arial and
// Helvetica → Roboto, Times New Roman → Noto Serif, Courier → Droid Sans Mono; fonts.xml aliases), in light and dark.
// Writes <out>-<scheme>.png (the viewport), <out>-<scheme>-full.png (the whole page) and <out>-<scheme>.json (every
// element's box in CSS px, document coordinates, for the frame comparison with the native tree).
//
//   NN_PLAYWRIGHT_DIR=<dir with node_modules/playwright> NN_ANDROID_FONTS=<dir with Roboto-Regular.ttf, NotoSerif-Regular.ttf,
//   DroidSansMono.ttf (adb pull /system/fonts/…)> node web-reference.mjs <url> <out-prefix> [--height 952] [--scheme light|dark|both]
//   [--width 427] [--scale 3] (another device: the Pixel 9 Pro Fold's inner display is 852 × 839 at 2.4375, a Pixel
//   Tablet 1280 × 727 at 2)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const args = process.argv.slice(2);
const url = args[0];
const out = args[1];
const opt = (name, d) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : d; };
if (!url || !out) { console.error('usage: web-reference.mjs <url> <out-prefix> [--height 952] [--scheme both]'); process.exit(2); }
const height = Number(opt('--height', 952));
const width = Number(opt('--width', 427));
const scale = Number(opt('--scale', 3));
const schemes = opt('--scheme', 'both') === 'both' ? ['light', 'dark'] : [opt('--scheme')];
const require = createRequire(path.join(process.env.NN_PLAYWRIGHT_DIR ?? process.cwd(), 'node_modules', 'x.js'));
const { chromium } = require('playwright');
const fontsDir = process.env.NN_ANDROID_FONTS;

const faces = [
  ['Arial', 'Roboto-Regular.ttf'], ['Helvetica', 'Roboto-Regular.ttf'], ['Helvetica Neue', 'Roboto-Regular.ttf'], ['Roboto', 'Roboto-Regular.ttf'],
  ['Times New Roman', 'NotoSerif-Regular.ttf'], ['Times', 'NotoSerif-Regular.ttf'], ['Courier New', 'DroidSansMono.ttf'], ['Courier', 'DroidSansMono.ttf'],
];
const fontCss = fontsDir ? faces.map(([family, file]) =>
  `@font-face { font-family: "${family}"; src: url("/__nnref/${file}"); font-weight: 100 900; font-style: normal; }`).join('\n') : '';

const browser = await chromium.launch({ headless: true, ...(process.env.NN_CHROME ? { executablePath: process.env.NN_CHROME } : {}) });
try {
  for (const scheme of schemes) {
    const context = await browser.newContext({
      viewport: { width, height }, deviceScaleFactor: scale, isMobile: true, hasTouch: true, colorScheme: scheme,
      userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel 9 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
    });
    const page = await context.newPage();
    // env(safe-area-inset-*) as the native viewport-fit=cover page sees it (NN_SAFE_AREA="top,right,bottom,left" CSS px)
    if (process.env.NN_SAFE_AREA) {
      const [top, right, bottom, left] = process.env.NN_SAFE_AREA.split(',').map((v) => Math.round(Number(v))); // CDP takes whole px
      const cdp = await context.newCDPSession(page);
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top, right, bottom, left } });
    }
    if (fontsDir) {
      await page.route('**/__nnref/*', (route) => route.fulfill({ body: fs.readFileSync(path.join(fontsDir, path.basename(new URL(route.request().url()).pathname))), contentType: 'font/ttf' }));
      await page.addInitScript((css) => {
        const add = () => {
          const s = document.createElement('style');
          // next/font's metric-adjusted fallbacks (`"Geist Fallback"`: src local("Arial")) find no Arial on Android, so
          // Chrome falls through to its default font, Roboto: the same face replaces them here
          const fallbacks = new Set();
          for (const sheet of document.styleSheets) {
            let rules = [];
            try { rules = sheet.cssRules; } catch {}
            for (const r of rules) if (r instanceof CSSFontFaceRule) {
              const f = r.style.getPropertyValue('font-family').replace(/["']/g, '').trim();
              if (f.endsWith(' Fallback')) fallbacks.add(f);
            }
          }
          s.textContent = css + [...fallbacks].map((f) => `\n@font-face { font-family: "${f}"; src: url("/__nnref/Roboto-Regular.ttf"); font-weight: 100 900; }`).join('');
          document.head.appendChild(s);
        };
        if (document.readyState !== 'loading') add(); else document.addEventListener('DOMContentLoaded', add);
      }, fontCss);
    }
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${out}-${scheme}.png` });
    await page.screenshot({ path: `${out}-${scheme}-full.png`, fullPage: true });
    const boxes = await page.evaluate(() => {
      const list = [];
      const walk = (el, depth) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(' ').slice(0, 40);
        list.push({ tag: el.tagName.toLowerCase(), cls: el.getAttribute('class') ?? '', depth, x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height,
          display: cs.display, font: `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily.split(',')[0]}`, text });
        for (const c of el.children) walk(c, depth + 1);
      };
      walk(document.body, 0);
      return { contentHeight: document.documentElement.scrollHeight, boxes: list };
    });
    fs.writeFileSync(`${out}-${scheme}.json`, JSON.stringify(boxes, null, 1));
    console.log(`${scheme}: ${boxes.boxes.length} boxes, content height ${boxes.contentHeight} px`);
    await context.close();
  }
} finally {
  await browser.close();
}
