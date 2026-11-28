const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizePacingConfig, RequestPacer, installPortalPacing, isPortalUrl } = require('../src/pacing');
const { PlaywrightPortalSession } = require('../src/playwrightSession');

function fakeClock() {
  let t = 1_000;
  const slept = [];
  return { now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; }, slept, advance: (ms) => { t += ms; } };
}

test('pacing is off unless an interval is given, and values are clamped', () => {
  assert.equal(normalizePacingConfig({}).intervalMs, 0);
  assert.equal(normalizePacingConfig().intervalMs, 0);
  assert.equal(normalizePacingConfig({ intervalMs: 'abc' }).intervalMs, 0);
  assert.equal(normalizePacingConfig({ intervalMs: -5 }).intervalMs, 0);
  assert.equal(normalizePacingConfig({ intervalMs: '1500', jitterMs: 300 }).intervalMs, 1500);
  assert.equal(normalizePacingConfig({ intervalMs: 999999999 }).intervalMs, 60_000);
  assert.equal(normalizePacingConfig({ allResources: true }).allResources, true);
  assert.equal(normalizePacingConfig({}).allResources, false);
});

test('the pacer spaces requests at least the interval apart and does not delay the first', async () => {
  const clock = fakeClock();
  const pacer = new RequestPacer({ intervalMs: 1000, now: clock.now, sleep: clock.sleep, random: () => 0 });
  await pacer.wait();
  await pacer.wait();
  await pacer.wait();
  assert.deepEqual(clock.slept, [1000, 1000]);
  assert.equal(pacer.pacedRequests, 3);
  assert.equal(pacer.waitedMs, 2000);
});

test('time already spent between requests counts towards the gap', async () => {
  const clock = fakeClock();
  const pacer = new RequestPacer({ intervalMs: 1000, now: clock.now, sleep: clock.sleep, random: () => 0 });
  await pacer.wait();
  clock.advance(700);
  await pacer.wait();
  clock.advance(5000);
  await pacer.wait();
  assert.deepEqual(clock.slept, [300]);
});

test('jitter only ever adds to the gap, up to its limit', async () => {
  const clock = fakeClock();
  const pacer = new RequestPacer({ intervalMs: 1000, jitterMs: 400, now: clock.now, sleep: clock.sleep, random: () => 0.999 });
  await pacer.wait();
  await pacer.wait();
  assert.ok(clock.slept[0] >= 1000 && clock.slept[0] <= 1400, String(clock.slept[0]));
});

test('concurrent callers queue behind each other instead of all firing at once', async () => {
  let t = 0;
  const starts = [];
  const sleep = (ms) => new Promise((resolve) => { t += ms; resolve(); });
  const pacer = new RequestPacer({ intervalMs: 500, now: () => t, sleep, random: () => 0 });
  await Promise.all([1, 2, 3, 4].map(async () => { await pacer.wait(); starts.push(t); }));
  const gaps = starts.slice(1).map((s, i) => s - starts[i]);
  assert.ok(gaps.every((g) => g >= 0));
  assert.equal(Math.max(...starts), 1500);
});

function fakeContext() {
  const listeners = {};
  let handler = null;
  return {
    on: (event, fn) => { listeners[event] = fn; },
    route: async (_pattern, fn) => { handler = fn; },
    emit: (event, arg) => listeners[event]?.(arg),
    handle: (url, type) => {
      const calls = [];
      return handler({ request: () => ({ url: () => url, resourceType: () => type }), continue: async () => { calls.push('continue'); } }).then(() => calls);
    },
    hasRoute: () => handler !== null,
  };
}
const req = (url, type) => ({ url: () => url, resourceType: () => type });
const portal = 'https://parents.msrit.edu/newparents/index.php';

test('navigations and API calls are paced, assets and other hosts are not, and every request still continues', async () => {
  const ctx = fakeContext();
  const waits = [];
  const pacer = { wait: async () => { waits.push('wait'); }, pacedRequests: 0, waitedMs: 0 };
  const stats = await installPortalPacing(ctx, { config: { intervalMs: 1000 }, pacer });
  assert.equal(stats.paced, true);
  assert.deepEqual(await ctx.handle(portal, 'document'), ['continue']);
  assert.deepEqual(await ctx.handle(portal, 'xhr'), ['continue']);
  assert.deepEqual(await ctx.handle(`${portal}.css`, 'stylesheet'), ['continue']);
  assert.deepEqual(await ctx.handle('https://example.com/x', 'document'), ['continue']);
  assert.equal(waits.length, 2);
});

test('allResources also paces assets', async () => {
  const ctx = fakeContext();
  let waits = 0;
  await installPortalPacing(ctx, { config: { intervalMs: 1000, allResources: true }, pacer: { wait: async () => { waits++; } } });
  await ctx.handle(`${portal}.css`, 'stylesheet');
  assert.equal(waits, 1);
});

test('with no interval nothing is routed, but portal requests are still counted for the log', async () => {
  const ctx = fakeContext();
  const stats = await installPortalPacing(ctx, { config: {} });
  assert.equal(stats.paced, false);
  assert.equal(ctx.hasRoute(), false);
  ctx.emit('request', req(portal, 'document'));
  ctx.emit('request', req(portal, 'xhr'));
  ctx.emit('request', req('https://example.com/a', 'document'));
  assert.equal(stats.summary(), 'Portal requests this session: 2 (document 1, xhr 1)');
});

test('only msrit.edu hosts count as the portal', () => {
  assert.equal(isPortalUrl('https://parents.msrit.edu/x'), true);
  assert.equal(isPortalUrl('https://msrit.edu/x'), true);
  assert.equal(isPortalUrl('https://evilmsrit.edu/x'), false);
  assert.equal(isPortalUrl('not a url'), false);
});

test('with a proxy configured the Scrapling reader is replaced by the browser path', () => {
  const options = { usn: 'x', dob: {}, secondFactor: {}, academicsMode: 'scrapling' };
  assert.equal(new PlaywrightPortalSession(options).academicsMode, 'scrapling');
  assert.equal(new PlaywrightPortalSession({ ...options, proxy: { server: 'socks5://127.0.0.1:40000' } }).academicsMode, 'auto');
  assert.equal(new PlaywrightPortalSession({ ...options, proxy: { server: 'socks5://127.0.0.1:40000' }, academicsMode: 'navigation' }).academicsMode, 'navigation');
});

test('the default academics mode needs no Python', () => {
  assert.equal(new PlaywrightPortalSession({ usn: 'x', dob: {}, secondFactor: {} }).academicsMode, 'navigation');
});
