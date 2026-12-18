import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { latencyStats } from './benchmarkSpeed.ts';

const port = Number(process.env.SPOKE_CANVAS_PORT ?? 5193);
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
const origin = `http://127.0.0.1:${port}`;
const samples = Number(process.argv[2] ?? 20);
assert.ok(Number.isInteger(samples) && samples > 0);
const { reports } = JSON.parse(await readFile(new URL('./nexus-run-01.json', import.meta.url)));
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const width of [390, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(6000);
    const failures = [];
    page.on('pageerror', error => failures.push(error.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/__spoke/vault') return route.fulfill({ status: 404, json: {} });
      if (url.pathname.startsWith('/__spoke/')) return route.fulfill({ json: { nexus: true, fireworks: true } });
      return route.continue();
    });
    await page.addInitScript(() => {
      localStorage.clear();
      localStorage.setItem('spoke.providers.v2', JSON.stringify({ engine: 'nexus', voice: 'browser' }));
      const fetch = window.fetch.bind(window);
      const ctx = CanvasRenderingContext2D.prototype;
      const draw = ctx.fillText;
      window.times = {};
      let stage = 'local', start, stream;
      addEventListener('keydown', event => {
        if (event.key === 'Enter') start = performance.now();
      }, true);
      ctx.fillText = function (label, ...rest) {
        const value = draw.call(this, label, ...rest);
        if (this.canvas.isConnected && start && !Object.hasOwn(window.times, stage) &&
            (stage === 'local' ? /^(cart|signup form)$/i.test(label) : label === stage)) {
          window.times[stage] = performance.now() - start;
        }
        return value;
      };
      window.fetch = (input, options) => {
        if (input !== '/__spoke/studio') return fetch(input, options);
        const body = new ReadableStream({ start(controller) { stream = controller; } });
        return Promise.resolve(new Response(body, { headers: { 'content-type': 'application/x-ndjson' } }));
      };
      window.push = event => {
        stage = event.type;
        const bytes = new TextEncoder().encode(JSON.stringify(event) + '\n');
        start = performance.now();
        stream.enqueue(bytes);
        if (stage === 'result') stream.close();
      };
    });
    for (const scenario of ['speed', 'visual']) {
      const { text, result } = reports.find(report => report.id === scenario).turns[0];
      const rows = [];
      for (let run = -2; run < samples; run++) {
        await page.goto(origin);
        await page.locator('.guide-primary').click();
        await page.locator('.mic-btn:enabled').waitFor();
        const input = page.locator('.composer-input');
        await input.fill(text);
        await page.evaluate(() => document.fonts.ready.then(() => true));
        await input.press('Enter');
        await page.waitForFunction(() => 'local' in window.times);
        for (const type of ['preview', 'result']) {
          const event = structuredClone({ ...result, type });
          event.board.items[0].text = type;
          await page.evaluate(event => window.push(event), event);
          await page.waitForFunction(stage => stage in window.times, type);
        }
        assert.deepEqual(failures, []);
        if (run >= 0) rows.push(await page.evaluate(() => window.times));
      }
      const stats = Object.fromEntries(['local', 'preview', 'result'].map(key => [key, latencyStats(rows.map(row => row[key]))]));
      console.log(JSON.stringify({ width, scenario, chrome: browser.version(), warmups: 2, stats, rows }));
    }
    await page.close();
  }
} finally {
  await browser.close();
}
