import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, openSync } from 'node:fs';
import { join } from 'node:path';

const [mode, root, reports] = process.argv.slice(2);
assert.ok(['ui', 'canvas'].includes(mode) && root && reports);
const port = mode === 'ui' ? '5184' : process.env.SPOKE_CANVAS_PORT ?? '5193';
const url = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['production.mjs'], {
  cwd: root,
  env: { ...process.env, SPOKE_PORT: port },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const exited = once(server, 'exit').then(([code]) => {
  throw new Error(`Spoke exited before ready: ${code}`);
});
let output;
try {
  const ready = once(server.stdout, 'data', { signal: AbortSignal.timeout(30000) });
  const [message] = await Promise.race([ready, exited]);
  assert.ok(message.toString().includes(`Spoke: ${url}`));
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  await response.body.cancel();
  const args = mode === 'ui'
    ? ['node_modules/@playwright/test/cli.js', 'test', '--workers=2', '--retries=0', '\\.spec\\.ts$']
    : ['benchmarkCanvas.mjs', '25'];
  if (mode === 'canvas') output = openSync(join(reports, 'canvas.jsonl'), 'w');
  const child = spawn(process.execPath, args, { stdio: ['ignore', output ?? 'inherit', 'inherit'] });
  const [code] = await once(child, 'close');
  assert.equal(code, 0, `${mode} failed`);
  assert.equal(server.exitCode, null, 'Spoke stopped during browser checks');
} finally {
  server.kill();
  if (output !== undefined) closeSync(output);
}
