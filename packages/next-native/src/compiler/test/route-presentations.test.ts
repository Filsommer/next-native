// next-native.config.json `routes` (SPEC §10.6a): route patterns → presentations, as the manifest carries them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { routeDetent, routePatternRegex, routePresentations } from '../config.ts';

test('routes: Next patterns as regexes over the URL path (dynamic, catch-all, optional, globs, groups, trailing slash)', () => {
  const m = (pattern: string, path: string) => new RegExp(routePatternRegex(pattern)).test(path);
  assert.ok(m('/login', '/login') && m('/login', '/login/') && !m('/login', '/login/x') && !m('/login', '/loginx'));
  assert.ok(m('/photo/[id]', '/photo/3') && !m('/photo/[id]', '/photo') && !m('/photo/[id]', '/photo/3/x'));
  assert.ok(m('/docs/[...slug]', '/docs/a/b') && !m('/docs/[...slug]', '/docs'));
  assert.ok(m('/docs/[[...slug]]', '/docs') && m('/docs/[[...slug]]', '/docs/a/b'));
  assert.ok(m('/onboarding/**', '/onboarding') && m('/onboarding/**', '/onboarding/step/2') && !m('/onboarding/**', '/onboardingx'));
  assert.ok(m('/(auth)/login', '/login'), 'route groups are not in URLs');
  assert.ok(m('/', '/') && !m('/', '/a'));
  assert.ok(m('/a.b/[x]', '/a.b/1') && !m('/a.b/[x]', '/aXb/1'), 'static parts are literal');
});

test('routes: detents are fractions, percentages, fit, medium (50 %) or large', () => {
  assert.deepEqual(['50%', 0.25, 'fit', 'large', 'medium', '0.75', '100%'].map(routeDetent), ['0.5', '0.25', 'fit', 'large', '0.5', '0.75', '1']);
  assert.deepEqual([0, 2, '150%', 'huge', null].map(routeDetent), [null, null, null, null, null]);
});

test('routes: validated, kebab names accepted, most specific pattern first, unknown values reported', () => {
  const warnings: string[] = [];
  const out = routePresentations({
    '/onboarding/**': { presentation: 'fullScreenModal' },
    '/onboarding/done': 'push',
    '/filters': { presentation: 'form-sheet', detents: ['50%', 'fit', 'large', 'fit'], grabber: true, cornerRadius: 20 },
    '/photo/[id]': { presentation: 'transparentModal', overInitial: true },
    '/x': { presentation: 'sideways' },
    'y': { presentation: 'formSheet' },
    '/login': { presentation: 'fullScreenModal', detents: ['50%'], extra: 1 },
  }, (m) => warnings.push(m));
  const order = out?.map((e) => e.pattern) ?? [];
  assert.deepEqual([...order].sort(), ['/filters', '/login', '/onboarding/**', '/onboarding/done', '/photo/[id]']);
  assert.ok(order.indexOf('/onboarding/done') < order.indexOf('/onboarding/**'), 'a static page before the glob that covers it');
  assert.deepEqual(out?.find((e) => e.pattern === '/filters'),
    { pattern: '/filters', regex: '^/filters/?$', presentation: 'formSheet', detents: ['0.5', 'fit', 'large'], grabber: true, cornerRadius: 20 });
  assert.equal(out?.find((e) => e.pattern === '/onboarding/done')?.presentation, 'push');
  assert.equal(out?.find((e) => e.pattern === '/photo/[id]')?.overInitial, true);
  assert.equal(out?.find((e) => e.pattern === '/login')?.detents, undefined, 'only a formSheet has detents');
  assert.equal(warnings.length, 4, warnings.join('\n'));
  assert.equal(routePresentations(undefined), null);
});
