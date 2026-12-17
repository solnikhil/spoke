import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const output = resolve('release');
await mkdir(output, { recursive: true });
const dir = await mkdtemp(join(output, 'Spoke-'));
await build({
  entryPoints: ['production.mjs', 'mcp.mjs'],
  outdir: dir,
  outExtension: { '.js': '.mjs' },
  target: 'node24',
  platform: 'node',
  bundle: true,
  format: 'esm',
  external: ['@primno/dpapi'],
  banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" },
});
for (const file of ['dist', 'localVoice.py', 'setup-provider.ps1', 'setup-voice.ps1', 'START.md', 'node_modules/@primno/dpapi', 'node_modules/node-gyp-build']) {
  await cp(file, join(dir, file), { recursive: true });
}
await writeFile(join(dir, 'Start Spoke.cmd'), '@echo off\r\ncd /d "%~dp0"\r\nnode production.mjs\r\nif errorlevel 1 pause\r\n');
const windows = process.platform === 'win32';
const zip = `${dir}${windows ? '.zip' : '.tar.gz'}`;
const tar = windows ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
execFileSync(tar, ['-a', '-cf', zip, '-C', dir, '.']);
const digest = createHash('sha256').update(await readFile(zip)).digest('hex');
await writeFile(`${zip}.sha256`, `${digest}  ${zip.slice(output.length + 1)}\n`);
console.log(zip, digest);
