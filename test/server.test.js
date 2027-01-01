import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createUptimeWebappServer } from '../server.js';

async function createTempDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'uptime-webapp-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function listen(server, t) {
  server.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('serves the standalone dashboard and manages its own job settings', async (t) => {
  const directory = await createTempDirectory(t);
  const requests = [];
  const scheduledCallbacks = [];
  const server = createUptimeWebappServer({
    jobsPath: join(directory, 'jobs.json'),
    historyPath: join(directory, 'history.jsonl'),
    captureScreenshot: async () => {},
    fetchImpl: async (...args) => {
      requests.push(args);
      return new Response(null, { status: 200 });
    },
    setTimeoutImpl: (callback) => {
      scheduledCallbacks.push(callback);
      return { unref() {} };
    },
    clearTimeoutImpl: () => {}
  });
  const origin = await listen(server, t);
  await new Promise(setImmediate);

  const page = await fetch(origin);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<title>Uptime<\/title>/);
  assert.equal((await fetch(`${origin}/../README.md`)).status, 404);

  const jobs = await fetch(`${origin}/api/jobs`);
  const initialJobs = await jobs.json();
  assert.equal(initialJobs.httpLochner.enabled, false);
  assert.equal(initialJobs.httpLochner.interval, 5);
  assert.deepEqual(await (await fetch(`${origin}/api/uptime-history`)).json(), []);

  const saved = await fetch(`${origin}/api/jobs`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ httpLochner: { enabled: true, interval: 10 } })
  });
  const savedJobs = await saved.json();
  assert.equal(savedJobs.httpLochner.enabled, true);
  assert.equal(savedJobs.httpLochner.interval, 10);
  assert.ok(savedJobs.httpLochner.nextRunAt);
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'jobs.json'), 'utf8')).httpLochnerEnabled, true);
  assert.equal(requests.length, 0);
  await scheduledCallbacks.shift()();
  assert.equal(requests.length, 1);
  assert.equal(requests[0][0], 'http://lochner.tech');
  assert.equal((await (await fetch(`${origin}/api/uptime-history`)).json())[0].outcome, 'ok');
});

test('runs the second HTTPS monitors on seconds-based intervals', async (t) => {
  const directory = await createTempDirectory(t);
  const requests = [];
  const scheduledCallbacks = [];
  const server = createUptimeWebappServer({
    jobsPath: join(directory, 'jobs.json'),
    historyPath: join(directory, 'history.jsonl'),
    captureScreenshot: async () => {},
    fetchImpl: async (...args) => {
      requests.push(args);
      return new Response(null, { status: 200 });
    },
    setTimeoutImpl: (callback) => {
      scheduledCallbacks.push(callback);
      return { unref() {} };
    },
    clearTimeoutImpl: () => {}
  });
  const origin = await listen(server, t);
  await new Promise(setImmediate);

  const initialJobs = await (await fetch(`${origin}/api/jobs`)).json();
  assert.equal(initialJobs.httpsLochnerSecond.url, 'https://lochner.tech');
  assert.equal(initialJobs.httpsLochnerSecond.interval, 60);
  assert.equal(initialJobs.httpsLochnerSecond.intervalUnit, 'seconds');
  assert.equal(initialJobs.httpsAlfmirSecond.url, 'https://alfmi.ai');
  assert.equal(initialJobs.httpsAlfmirSecond.interval, 60);
  assert.equal(initialJobs.httpsAlfmirSecond.intervalUnit, 'seconds');
  assert.equal(initialJobs.httpsLemmySecond.url, 'https://lemmy.lochner.tech');
  assert.equal(initialJobs.httpsLemmySecond.interval, 60);
  assert.equal(initialJobs.httpsLemmySecond.intervalUnit, 'seconds');
  assert.equal(initialJobs.httpsNewsSecond.url, 'https://news.lochner.tech');
  assert.equal(initialJobs.httpsNewsSecond.interval, 60);
  assert.equal(initialJobs.httpsNewsSecond.intervalUnit, 'seconds');

  const saved = await fetch(`${origin}/api/jobs`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ httpsLemmySecond: { enabled: true, interval: 15 } })
  });
  const savedJobs = await saved.json();
  assert.equal(savedJobs.httpsLemmySecond.enabled, true);
  assert.equal(savedJobs.httpsLemmySecond.interval, 15);
  assert.ok(savedJobs.httpsLemmySecond.nextRunAt);
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'jobs.json'), 'utf8')).httpsLemmySecondIntervalSeconds, 15);

  await scheduledCallbacks.at(-1)();
  assert.equal(requests.at(-1)[0], 'https://lemmy.lochner.tech');
  const history = await (await fetch(`${origin}/api/uptime-history`)).json();
  assert.equal(history[0].job, 'httpsLemmySecond');
  assert.equal(history[0].url, 'https://lemmy.lochner.tech');

  const clamped = await fetch(`${origin}/api/jobs`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ httpsNewsSecond: { interval: 90_000 } })
  });
  assert.equal((await clamped.json()).httpsNewsSecond.interval, 86_400);
});

test('loads local history and rejects unsupported or oversized job updates', async (t) => {
  const directory = await createTempDirectory(t);
  const historyPath = join(directory, 'history.jsonl');
  await writeFile(historyPath, `${JSON.stringify({ url: 'https://lochner.tech', ranAt: '2026-10-18T12:00:00.000Z', outcome: 'ok' })}\ninvalid\n`);
  const server = createUptimeWebappServer({
    jobsPath: join(directory, 'jobs.json'),
    historyPath,
    fetchImpl: async () => { throw new Error('Unexpected check request.'); }
  });
  const origin = await listen(server, t);

  assert.deepEqual(await (await fetch(`${origin}/api/uptime-history`)).json(), [
    { url: 'https://lochner.tech', ranAt: '2026-10-18T12:00:00.000Z', outcome: 'ok' }
  ]);
  const unsupported = await fetch(`${origin}/api/jobs`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ unknown: { enabled: true } })
  });
  assert.equal(unsupported.status, 400);
  const oversized = await fetch(`${origin}/api/jobs`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: ' '.repeat(16 * 1024 + 1)
  });
  assert.equal(oversized.status, 413);
  assert.equal((await fetch(`${origin}/api/uptime-history`, { method: 'PATCH' })).status, 405);
});

test('serves only the most recent history entries when a limit is requested', async (t) => {
  const directory = await createTempDirectory(t);
  const historyPath = join(directory, 'history.jsonl');
  const entries = ['first', 'second', 'third'].map((job, index) => ({
    job,
    url: 'https://lochner.tech',
    ranAt: new Date(Date.UTC(2026, 9, 18, 12, index)).toISOString(),
    outcome: 'ok'
  }));
  await writeFile(historyPath, `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`);
  const server = createUptimeWebappServer({
    jobsPath: join(directory, 'jobs.json'),
    historyPath,
    fetchImpl: async () => { throw new Error('Unexpected check request.'); }
  });
  const origin = await listen(server, t);

  const all = await (await fetch(`${origin}/api/uptime-history`)).json();
  assert.deepEqual(all.map((entry) => entry.job), ['third', 'second', 'first']);

  const limited = await (await fetch(`${origin}/api/uptime-history?limit=2`)).json();
  assert.deepEqual(limited.map((entry) => entry.job), ['third', 'second']);

  const invalid = await (await fetch(`${origin}/api/uptime-history?limit=nope`)).json();
  assert.equal(invalid.length, 3);
});

test('saves a page screenshot for each web check and serves it', async (t) => {
  const directory = await createTempDirectory(t);
  const screenshotDir = join(directory, 'screenshots');
  const captured = [];
  const scheduledCallbacks = [];
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const server = createUptimeWebappServer({
    jobsPath: join(directory, 'jobs.json'),
    historyPath: join(directory, 'history.jsonl'),
    screenshotDir,
    captureScreenshot: async (url, screenshotPath) => {
      captured.push({ url, screenshotPath });
      await writeFile(screenshotPath, png);
    },
    fetchImpl: async () => new Response(null, { status: 200 }),
    setTimeoutImpl: (callback) => {
      scheduledCallbacks.push(callback);
      return { unref() {} };
    },
    clearTimeoutImpl: () => {}
  });
  const origin = await listen(server, t);
  await new Promise(setImmediate);

  await fetch(`${origin}/api/jobs`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ httpLochner: { enabled: true } })
  });
  await scheduledCallbacks.shift()();

  assert.equal(captured.length, 1);
  assert.equal(captured[0].url, 'http://lochner.tech');
  const history = await (await fetch(`${origin}/api/uptime-history`)).json();
  const entry = history[0];
  assert.ok(entry.id);
  assert.equal(entry.screenshot, `/api/screenshots/${entry.id}.png`);
  assert.equal(captured[0].screenshotPath, join(screenshotDir, `${entry.id}.png`));

  const image = await fetch(`${origin}${entry.screenshot}`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  assert.equal((await fetch(`${origin}/api/screenshots/missing.png`)).status, 404);
  assert.equal((await fetch(`${origin}/api/screenshots/..%2Fsecret.png`)).status, 404);
  assert.equal((await fetch(`${origin}${entry.screenshot}`, { method: 'POST' })).status, 405);
});

test('records the check even when its screenshot cannot be saved', async (t) => {
  const directory = await createTempDirectory(t);
  const scheduledCallbacks = [];
  const server = createUptimeWebappServer({
    jobsPath: join(directory, 'jobs.json'),
    historyPath: join(directory, 'history.jsonl'),
    screenshotDir: join(directory, 'screenshots'),
    captureScreenshot: async () => { throw new Error('Browser unavailable.'); },
    fetchImpl: async () => new Response(null, { status: 200 }),
    setTimeoutImpl: (callback) => {
      scheduledCallbacks.push(callback);
      return { unref() {} };
    },
    clearTimeoutImpl: () => {}
  });
  const origin = await listen(server, t);
  await new Promise(setImmediate);

  await fetch(`${origin}/api/jobs`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ httpLochner: { enabled: true } })
  });
  await scheduledCallbacks.shift()();

  const history = await (await fetch(`${origin}/api/uptime-history`)).json();
  assert.equal(history[0].outcome, 'ok');
  assert.equal('screenshot' in history[0], false);
});

test('prunes screenshots older than 24 hours', async (t) => {
  const directory = await createTempDirectory(t);
  const screenshotDir = join(directory, 'screenshots');
  await mkdir(screenshotDir, { recursive: true });
  const oldPath = join(screenshotDir, 'old.png');
  const recentPath = join(screenshotDir, 'recent.png');
  await writeFile(oldPath, 'old');
  await writeFile(recentPath, 'recent');
  const now = Date.now();
  await utimes(oldPath, new Date(now - 25 * 60 * 60 * 1000), new Date(now - 25 * 60 * 60 * 1000));
  await utimes(recentPath, new Date(now - 60 * 60 * 1000), new Date(now - 60 * 60 * 1000));

  const scheduledCallbacks = [];
  const server = createUptimeWebappServer({
    jobsPath: join(directory, 'jobs.json'),
    historyPath: join(directory, 'history.jsonl'),
    screenshotDir,
    captureScreenshot: async (url, screenshotPath) => writeFile(screenshotPath, 'new'),
    fetchImpl: async () => new Response(null, { status: 200 }),
    setTimeoutImpl: (callback) => {
      scheduledCallbacks.push(callback);
      return { unref() {} };
    },
    clearTimeoutImpl: () => {}
  });
  const origin = await listen(server, t);
  await new Promise(setImmediate);

  await fetch(`${origin}/api/jobs`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ httpLochner: { enabled: true } })
  });
  await scheduledCallbacks.shift()();

  await assert.rejects(stat(oldPath), { code: 'ENOENT' });
  assert.equal((await stat(recentPath)).isFile(), true);
  const history = await (await fetch(`${origin}/api/uptime-history`)).json();
  const screenshotPath = join(screenshotDir, `${history[0].id}.png`);
  assert.equal((await stat(screenshotPath)).isFile(), true);
});

test('hides news and lemmy graphs unless their environment flags are enabled', async (t) => {
  const directory = await createTempDirectory(t);
  const options = {
    jobsPath: join(directory, 'jobs.json'),
    historyPath: join(directory, 'history.jsonl'),
    fetchImpl: async () => { throw new Error('Unexpected check request.'); }
  };

  const hidden = createUptimeWebappServer(options);
  const hiddenOrigin = await listen(hidden, t);
  assert.deepEqual(await (await fetch(`${hiddenOrigin}/api/config`)).json(), {
    showNewsGraphs: false,
    showLemmyGraphs: false
  });
  assert.equal((await fetch(`${hiddenOrigin}/api/config`, { method: 'POST' })).status, 405);

  const visible = await listen(createUptimeWebappServer({ ...options, showNewsGraphs: true }), t);
  assert.deepEqual(await (await fetch(`${visible}/api/config`)).json(), {
    showNewsGraphs: true,
    showLemmyGraphs: false
  });
});

test('persists the monitor display order', async (t) => {
  const directory = await createTempDirectory(t);
  const orderPath = join(directory, 'monitor-order.json');
  const server = createUptimeWebappServer({
    jobsPath: join(directory, 'jobs.json'),
    historyPath: join(directory, 'history.jsonl'),
    orderPath,
    fetchImpl: async () => { throw new Error('Unexpected check request.'); }
  });
  const origin = await listen(server, t);

  const initialOrder = await (await fetch(`${origin}/api/monitor-order`)).json();
  assert.equal(initialOrder[0], 'httpLochner');
  assert.equal(initialOrder.length, new Set(initialOrder).size);

  const reversed = [...initialOrder].reverse();
  const saved = await fetch(`${origin}/api/monitor-order`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(reversed)
  });
  assert.deepEqual(await saved.json(), reversed);
  assert.deepEqual(JSON.parse(await readFile(orderPath, 'utf8')), reversed);

  const partial = await fetch(`${origin}/api/monitor-order`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(['httpsNews', 'httpsNews', 'unknown'])
  });
  const normalized = await partial.json();
  assert.equal(normalized[0], 'httpsNews');
  assert.equal(normalized.length, initialOrder.length);
  assert.equal(new Set(normalized).size, initialOrder.length);

  const invalid = await fetch(`${origin}/api/monitor-order`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ nope: true })
  });
  assert.equal(invalid.status, 400);
  assert.equal((await fetch(`${origin}/api/monitor-order`, { method: 'POST' })).status, 405);
});
