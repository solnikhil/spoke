import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const dev = process.argv.includes('--dev');
const keep = process.argv.includes('--keep-profile');
const executable = dev ? createRequire(import.meta.url)('electron') : resolve('desktop/dist/build/win-unpacked/Spoke.exe');
const runtime = dev ? resolve('desktop/dist/runtime') : resolve('desktop/dist/build/win-unpacked/resources/runtime');

function requireFile(file, hint) {
  try {
    accessSync(file, constants.F_OK);
  } catch {
    throw new Error(`Missing ${file}. ${hint}`);
  }
}

if (!existsSync(executable)) {
  throw new Error(`Missing ${executable}. Run npm run desktop:pack first or pass --dev after desktop:prepare.`);
}
if (!dev) requireFile(resolve('desktop/dist/build/win-unpacked/resources/app.asar'), 'Run npm run desktop:pack first.');
requireFile(join(runtime, 'node.exe'), 'Run npm run desktop:prepare first.');
for (const file of ['production.mjs', 'mcp.mjs', 'dist/index.html', 'node_modules/@primno/dpapi']) {
  requireFile(join(runtime, file), dev ? 'Run npm run desktop:prepare first.' : 'Reinstall Spoke or rerun npm run desktop:pack.');
}

const native = spawnSync(join(runtime, 'node.exe'), ['-e', `
  const file = require.resolve('@primno/dpapi');
  if (!file.startsWith(process.cwd() + require('node:path').sep) || !require(file).isPlatformSupported) process.exit(1);
`], { cwd: runtime, stdio: 'inherit' });
if (native.error) throw native.error;
if (native.status !== 0) throw new Error('Missing packaged Windows provider support');

const base = resolve('desktop/dist');
const profile = await mkdtemp(join(base, 'smoke-'));
const scratch = {
  USERPROFILE: join(profile, 'profile'),
  HOME: join(profile, 'profile'),
  APPDATA: join(profile, 'appdata'),
  LOCALAPPDATA: join(profile, 'localappdata'),
  TEMP: join(profile, 'temp'),
  TMP: join(profile, 'temp'),
};
for (const directory of Object.values(scratch)) await mkdir(directory, { recursive: true });

const keepNames = new Set([
  'SystemRoot', 'windir', 'PATH', 'Path', 'PATHEXT', 'ComSpec', 'OS', 'SystemDrive',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'PROCESSOR_IDENTIFIER',
  'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'ProgramData', 'CommonProgramFiles', 'CommonProgramFiles(x86)',
  'USERNAME', 'USERDOMAIN', 'HOMEDRIVE', 'HOMEPATH', 'LANG', 'LC_ALL',
]);
const env = {};
for (const [name, value] of Object.entries(process.env)) {
  if (keepNames.has(name) && typeof value === 'string') env[name] = value;
}
Object.assign(env, scratch, {
  SPOKE_HANDOFF_DIR: join(profile, 'handoffs'),
  SPOKE_VAULT_ROOT: join(profile, 'vault'),
});
for (const name of ['NODE_OPTIONS', 'NODE_PATH', 'ELECTRON_RUN_AS_NODE', 'SPOKE_PORT', 'SPOKE_VOICE_PYTHON',
  'FIREWORKS_API_KEY', 'DEEPGRAM_API_KEY', 'GEMINI_API_KEY', 'SPOKE_MCP_TOKEN', 'SPOKE_MCP_URL', 'SPOKE_T3_MCP_URL', 'SPOKE_T3_PROJECT_ID']) {
  delete env[name];
}

const args = [`--user-data-dir=${profile}`, '--spoke-smoke'];
if (dev) args.unshift('.');
let result;
let failed = false;
try {
  result = spawnSync(executable, args, { env, stdio: 'inherit', timeout: 30000 });
  if (result.error?.code === 'ETIMEDOUT') throw new Error(`Desktop smoke timed out. Profile kept at ${profile}`);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Desktop smoke failed with status ${result.status}. Profile kept at ${profile}`);
  console.log(`Spoke ${dev ? 'development' : 'packaged'} smoke passed`);
} catch (error) {
  failed = true;
  throw error;
} finally {
  if (keep || failed) console.log(`Smoke profile kept at ${profile}`);
  else await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
if (existsSync(base)) {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const name of readdirSync(base)) {
    if (!name.startsWith('smoke-') || join(base, name) === profile) continue;
    const path = join(base, name);
    try {
      if (statSync(path).mtimeMs < cutoff) rmSync(path, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
    } catch {}
  }
}
