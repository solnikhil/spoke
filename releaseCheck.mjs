import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { chromium } from 'playwright';

const archive = resolve(process.argv[2]);
const digest = createHash('sha256').update(await readFile(archive)).digest('hex');
assert.equal((await readFile(`${archive}.sha256`, 'utf8')).split(' ')[0], digest);
const root = await mkdtemp(resolve('node_modules/spoke-check-'));
const tar = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
execFileSync(tar, ['-xf', archive, '-C', root]);
const port = '5197';
const url = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['production.mjs'], {
  cwd: root,
  env: { ...process.env, SPOKE_PORT: port, SPOKE_VAULT_ROOT: join(root, 'test-data'), SPOKE_HANDOFF_DIR: `${root}-handoffs` },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const client = new Client({ name: 'spoke-check', version: '1' });
let browser;
try {
  const ready = await Promise.race([once(server.stdout, 'data'), once(server, 'exit')]);
  assert.match(String(ready[0]), /Spoke: http/);
  for (const endpoint of ['engines', 'providers', 'handoffs']) {
    const response = await fetch(`${url}/__spoke/${endpoint}`, { headers: { 'x-spoke-handoff': '1', origin: url } });
    assert.equal(response.status, 200, endpoint);
    await response.json();
  }
  assert.equal((await fetch(`${url}/production.mjs`)).status, 404);
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [join(root, 'mcp.mjs')],
    env: { SPOKE_HANDOFF_DIR: `${root}-handoffs` },
  }));
  assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(), ['get_board_image', 'get_handoff', 'list_handoffs', 'report_progress']);
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const failures = [];
  page.on('pageerror', error => failures.push(error.message));
  await page.route('**/*', route => route.request().url().startsWith(`${url}/`) ? route.continue() : route.abort());
  await page.addInitScript(() => localStorage.setItem('spoke.providers.v2', JSON.stringify({ engine: 'local', voice: 'browser' })));
  await page.goto(url);
  await page.locator('.guide-primary').click();
  const input = page.locator('.composer-input');
  await input.fill('Add an offline map for commuters');
  const backup = page.waitForResponse(r => r.url().includes('/__spoke/vault') && r.request().method() === 'POST');
  await input.press('Enter');
  assert.equal((await backup).status(), 200);
  await page.reload();
  await page.getByRole('button', { name: 'Transcript, outline and history' }).click();
  await page.getByRole('tab', { name: /Outline/ }).click();
  await page.locator('.outline-main').filter({ hasText: /offline map/i }).waitFor();
  assert.deepEqual(failures, []);
  console.log('Verified archive, local API, MCP tools, browser edit, SQLite backup and reload.');
} finally {
  await browser?.close();
  await client.close();
  server.kill();
}
