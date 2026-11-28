/**
 * Optional pacing of requests to the college portal. A portal firewall can
 * turn a connection away after a burst of requests, so a caller can ask for
 * requests to be spaced out.
 *
 * Off unless `intervalMs` is a positive number of milliseconds: then each
 * paced request waits until at least that long after the previous one started
 * (plus up to `jitterMs` of random extra). By default only navigations and
 * XHR/fetch calls are paced; page assets (css, js, images) pass straight
 * through. `allResources: true` paces those too.
 *
 * The gap is kept per browser session. Sessions running side by side each
 * keep their own.
 */
const PORTAL_HOST_SUFFIX = 'msrit.edu';
const PACED_RESOURCE_TYPES = new Set(['document', 'xhr', 'fetch']);
const MAX_INTERVAL_MS = 60_000;

function nonNegativeInt(value, max) {
  const n = Number.parseInt(String(value ?? '').trim(), 10);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(n, max);
}

/** Pacing options as given by a caller (numbers or numeric strings) clamped to what the pacer accepts. */
function normalizePacingConfig({ intervalMs, jitterMs, allResources } = {}) {
  return {
    intervalMs: nonNegativeInt(intervalMs, MAX_INTERVAL_MS),
    jitterMs: nonNegativeInt(jitterMs, MAX_INTERVAL_MS),
    allResources: allResources === true,
  };
}

/** Hands out start times at least `intervalMs` apart, in the order callers ask. */
class RequestPacer {
  constructor({ intervalMs, jitterMs = 0, now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), random = Math.random }) {
    this.intervalMs = intervalMs;
    this.jitterMs = jitterMs;
    this.now = now;
    this.sleep = sleep;
    this.random = random;
    this.nextAt = 0;
    this.waitedMs = 0;
    this.pacedRequests = 0;
  }

  async wait() {
    const start = Math.max(this.now(), this.nextAt);
    // Claim the slot before awaiting so concurrent callers queue behind it.
    this.nextAt = start + this.intervalMs + Math.floor(this.random() * (this.jitterMs + 1));
    const delay = start - this.now();
    this.pacedRequests++;
    if (delay > 0) {
      this.waitedMs += delay;
      await this.sleep(delay);
    }
  }
}

function isPortalUrl(url) {
  try {
    const host = new URL(url).hostname;
    return host === PORTAL_HOST_SUFFIX || host.endsWith(`.${PORTAL_HOST_SUFFIX}`);
  } catch {
    return false;
  }
}

/**
 * Counts portal requests on a browser context (always, so a session's real request
 * volume shows up in the log) and paces them when configured. Returns
 * `summary()` for a log line. A context without routing (test doubles) is left alone.
 */
async function installPortalPacing(context, { config: given = {}, pacer = null } = {}) {
  const config = normalizePacingConfig(given);
  const counts = {};
  let total = 0;
  if (typeof context?.on === 'function') {
    context.on('request', (request) => {
      if (!isPortalUrl(request.url())) return;
      const type = request.resourceType();
      counts[type] = (counts[type] || 0) + 1;
      total++;
    });
  }
  const active = config.intervalMs > 0 && typeof context?.route === 'function';
  const activePacer = active ? (pacer || new RequestPacer(config)) : null;
  if (activePacer) {
    await context.route('**/*', async (route) => {
      const request = route.request();
      if (isPortalUrl(request.url()) && (config.allResources || PACED_RESOURCE_TYPES.has(request.resourceType()))) {
        await activePacer.wait();
      }
      await route.continue().catch(() => {});
    });
  }
  return {
    paced: Boolean(activePacer),
    summary() {
      const parts = Object.entries(counts).map(([type, n]) => `${type} ${n}`).join(', ');
      const pacing = activePacer ? `; paced ${activePacer.pacedRequests} at ${config.intervalMs}ms, waited ${Math.round(activePacer.waitedMs / 1000)}s` : '';
      return `Portal requests this session: ${total}${parts ? ` (${parts})` : ''}${pacing}`;
    },
  };
}

module.exports = { MAX_INTERVAL_MS, nonNegativeInt, normalizePacingConfig, RequestPacer, installPortalPacing, isPortalUrl };
