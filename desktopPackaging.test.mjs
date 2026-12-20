import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkBuilt, checkConfig, formatSummary, parseLatestYml } from './ci/package.mjs';
import { scanPaths, scanText } from './ci/privacy.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const { buildConfig, releaseSettings } = require('./desktop/releaseConfig.cjs');
const manifest = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const baseBuilder = JSON.parse(readFileSync(path.join(ROOT, 'desktop', 'builder.json'), 'utf8'));
const SIGNED_ENV = { SPOKE_UPDATE_FEED: 'https://updates.spoke.example/win/', SPOKE_PUBLISHER: 'CN=Spoke Labs, O=Spoke' };
const CLEAN_ENV = {};

function sha512(buffer) {
  return createHash('sha512').update(buffer).digest('base64');
}

function latestYml(version, installerName, buffer, publisher = SIGNED_ENV.SPOKE_PUBLISHER) {
  return [
    `version: ${version}`,
    'files:',
    `  - url: ${installerName}`,
    `    sha512: ${sha512(buffer)}`,
    `    size: ${buffer.length}`,
    `path: ${installerName}`,
    `sha512: ${sha512(buffer)}`,
    "releaseDate: '2026-12-18T10:00:00.000Z'",
    `publisherName: '${publisher}'`,
    '',
  ].join('\n');
}

function installersName(version) {
  return `Spoke Setup ${version}.exe`;
}

function makeFixture(t, options = {}) {
  const signed = options.signed ?? false;
  const env = signed ? SIGNED_ENV : CLEAN_ENV;
  const root = mkdtempSync(path.join(os.tmpdir(), 'spoke-package-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, 'package.json'), JSON.stringify(manifest, null, 2));
  mkdirSync(path.join(root, 'desktop'), { recursive: true });
  for (const file of ['builder.json', 'main.cjs', 'preload.cjs', 'diagnostics.cjs', 'updates.cjs', 'server.mjs', 'prepare.mjs', 'releaseConfig.cjs', 'smoke.mjs', 'spoke.ico']) {
    cpSync(path.join(ROOT, 'desktop', file), path.join(root, 'desktop', file));
  }
  for (const module of ['@primno/dpapi', 'node-gyp-build']) {
    const directory = path.join(root, 'node_modules', module);
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, 'package.json'), '{}');
  }
  const config = buildConfig(baseBuilder, env);
  const app = path.join(root, 'desktop', 'dist', 'app');
  mkdirSync(app, { recursive: true });
  writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: manifest.name, productName: manifest.productName, version: manifest.version, description: manifest.description, main: 'main.cjs' }));
  for (const file of config.files) {
    if (file === 'updates.cjs') writeFileSync(path.join(app, file), 'const { autoUpdater } = require("electron-updater");\n');
    else cpSync(path.join(ROOT, 'desktop', file), path.join(app, file));
  }
  const build = path.join(root, 'desktop', 'dist', 'build');
  const unpacked = path.join(build, 'win-unpacked');
  const resources = path.join(unpacked, 'resources');
  const runtime = path.join(resources, 'runtime');
  mkdirSync(path.join(runtime, 'dist'), { recursive: true });
  mkdirSync(path.join(runtime, 'node_modules', '@primno', 'dpapi'), { recursive: true });
  writeFileSync(path.join(unpacked, 'Spoke.exe'), 'exe');
  writeFileSync(path.join(resources, 'app.asar'), 'asar');
  writeFileSync(path.join(runtime, 'production.mjs'), "const header = 'x-spoke-desktop'; const callback = '/__spoke/direct/callback';\n");
  writeFileSync(path.join(runtime, 'mcp.mjs'), 'export {};\n');
  writeFileSync(path.join(runtime, 'node.exe'), 'node');
  writeFileSync(path.join(runtime, 'dist', 'index.html'), '<html></html>');
  writeFileSync(path.join(runtime, 'localVoice.py'), '');
  writeFileSync(path.join(runtime, 'node_modules', '@primno', 'dpapi', 'package.json'), '{}');
  const installerName = installersName(manifest.version);
  const installer = Buffer.from('installer-bytes');
  writeFileSync(path.join(build, installerName), installer);
  if (signed) {
    writeFileSync(path.join(build, `${installerName}.blockmap`), 'blockmap');
    writeFileSync(path.join(build, 'latest.yml'), latestYml(manifest.version, installerName, installer));
  }
  return { root, build, app, runtime, installerName, installer, env };
}

const okSpawn = publisher => (command, args, options) => {
  assert.equal(command, 'powershell.exe');
  assert.ok(options.env.SPOKE_VERIFY_FILE.endsWith('.exe'));
  assert.match(args.join(' '), /Get-AuthenticodeSignature/);
  return { status: 0, stdout: `SUBJECT=CN=Spoke Labs, O=Spoke Labs, C=US\r\n`, stderr: '' };
};

test('release settings stay unsigned unless feed and publisher are both valid', () => {
  assert.deepEqual(releaseSettings({}), { signed: false, feed: null, publisher: null });
  assert.deepEqual(releaseSettings({ SPOKE_UPDATE_FEED: '  ', SPOKE_PUBLISHER: ' ' }), { signed: false, feed: null, publisher: null });
  assert.deepEqual(releaseSettings(SIGNED_ENV), { signed: true, feed: 'https://updates.spoke.example/win/', publisher: SIGNED_ENV.SPOKE_PUBLISHER });
  assert.deepEqual(releaseSettings({ SPOKE_UPDATE_FEED: ' https://updates.spoke.example/win ', SPOKE_PUBLISHER: ' CN=Spoke ' }), { signed: true, feed: 'https://updates.spoke.example/win', publisher: 'CN=Spoke' });
  const invalid = [
    { SPOKE_UPDATE_FEED: 'https://updates.spoke.example/win' },
    { SPOKE_PUBLISHER: 'CN=Spoke' },
    { SPOKE_UPDATE_FEED: 'http://updates.spoke.example/win', SPOKE_PUBLISHER: 'CN=Spoke' },
    { SPOKE_UPDATE_FEED: 'https://user:pass@updates.spoke.example/win', SPOKE_PUBLISHER: 'CN=Spoke' },
    { SPOKE_UPDATE_FEED: 'https://updates.spoke.example/win?channel=beta', SPOKE_PUBLISHER: 'CN=Spoke' },
    { SPOKE_UPDATE_FEED: 'https://updates.spoke.example/win#frag', SPOKE_PUBLISHER: 'CN=Spoke' },
    { SPOKE_UPDATE_FEED: 'not a url', SPOKE_PUBLISHER: 'CN=Spoke' },
    { SPOKE_UPDATE_FEED: 'https://updates.spoke.example/win path', SPOKE_PUBLISHER: 'CN=Spoke' },
    { SPOKE_UPDATE_FEED: 'https://updates.spoke.example/win', SPOKE_PUBLISHER: 'CN=Spoke\nEvil' },
    { SPOKE_UPDATE_FEED: 'https://updates.spoke.example/win', SPOKE_PUBLISHER: 'x'.repeat(201) },
    { SPOKE_UPDATE_FEED: 'file:///C:/updates', SPOKE_PUBLISHER: 'CN=Spoke' },
  ];
  for (const env of invalid) assert.throws(() => releaseSettings(env), /feed|publisher|HTTPS|valid/i, JSON.stringify(env));
});

test('signed builder config forces signing, adds the updater once and leaves the base untouched', () => {
  const base = structuredClone(baseBuilder);
  const unsigned = buildConfig(baseBuilder, {});
  assert.deepEqual(unsigned, base);
  assert.equal(unsigned.forceCodeSigning, undefined);
  assert.deepEqual(unsigned.files, ['main.cjs', 'preload.cjs', 'diagnostics.cjs']);
  const signed = buildConfig(baseBuilder, SIGNED_ENV);
  assert.deepEqual(baseBuilder, base);
  assert.equal(signed.forceCodeSigning, true);
  assert.equal(signed.win.publisherName, SIGNED_ENV.SPOKE_PUBLISHER);
  assert.equal(signed.win.verifyUpdateCodeSignature, true);
  assert.equal(signed.win.icon, 'desktop/spoke.ico');
  assert.deepEqual(signed.publish, { provider: 'generic', url: 'https://updates.spoke.example/win/' });
  assert.deepEqual(signed.files, ['main.cjs', 'preload.cjs', 'diagnostics.cjs', 'updates.cjs']);
  const prelisted = buildConfig({ ...baseBuilder, files: [...baseBuilder.files, 'updates.cjs'] }, SIGNED_ENV);
  assert.equal(prelisted.files.filter(file => file === 'updates.cjs' || file === 'updates.cjs').length, 1);
});

test('builder.cjs reads signing settings from the process environment', () => {
  const script = "process.stdout.write(JSON.stringify(require('./desktop/builder.cjs')))";
  const unsigned = spawnSync(process.execPath, ['-e', script], { cwd: ROOT, env: { ...process.env, SPOKE_UPDATE_FEED: '', SPOKE_PUBLISHER: '' }, encoding: 'utf8' });
  assert.equal(unsigned.status, 0, unsigned.stderr);
  assert.equal(JSON.parse(unsigned.stdout).forceCodeSigning, undefined);
  assert.equal(JSON.parse(unsigned.stdout).publish, null);
  const signed = spawnSync(process.execPath, ['-e', script], { cwd: ROOT, env: { ...process.env, ...SIGNED_ENV }, encoding: 'utf8' });
  assert.equal(signed.status, 0, signed.stderr);
  const config = JSON.parse(signed.stdout);
  assert.equal(config.forceCodeSigning, true);
  assert.equal(config.publish.url, SIGNED_ENV.SPOKE_UPDATE_FEED);
  assert.ok(config.files.includes('updates.cjs'));
  const broken = spawnSync(process.execPath, ['-e', script], { cwd: ROOT, env: { ...process.env, SPOKE_UPDATE_FEED: 'http://insecure.example' }, encoding: 'utf8' });
  assert.notEqual(broken.status, 0);
});

test('repository packaging configuration passes the readiness check', () => {
  // A fresh checkout has not built desktop/dist yet; the built check runs after `npm run release`.
  const clean = checkConfig(ROOT, CLEAN_ENV, { requireBuiltSources: false });
  assert.equal(clean.settings.signed, false);
  assert.equal(clean.config.publish, null);
  assert.equal(clean.config.files.includes('updates.cjs'), false);
  assert.ok(clean.config.files.includes('diagnostics.cjs'));
  const signed = checkConfig(ROOT, SIGNED_ENV, { requireBuiltSources: false });
  assert.equal(signed.settings.signed, true);
  assert.equal(signed.config.forceCodeSigning, true);
  assert.ok(signed.config.files.includes('updates.cjs'));
  const summary = formatSummary({ settings: signed.settings, built: null });
  assert.match(summary, /Signing: forced/);
  assert.match(summary, /Updates: configured/);
  assert.equal(summary.includes('updates.spoke.example'), false);
  assert.match(formatSummary({ settings: clean.settings, built: null }), /unsigned build/);
});

test('configuration check rejects weakened fuses, signature checks or missing sources', t => {
  const { root } = makeFixture(t);
  const mutate = change => {
    const file = path.join(root, 'desktop', 'builder.json');
    const original = readFileSync(file, 'utf8');
    writeFileSync(file, JSON.stringify(change(JSON.parse(original))));
    try {
      assert.throws(() => checkConfig(root, CLEAN_ENV));
    } finally {
      writeFileSync(file, original);
    }
  };
  mutate(config => ({ ...config, electronFuses: { ...config.electronFuses, runAsNode: true } }));
  mutate(config => ({ ...config, asar: false }));
  mutate(config => ({ ...config, win: { ...config.win, verifyUpdateCodeSignature: false } }));
  mutate(config => ({ ...config, nsis: { ...config.nsis, perMachine: true } }));
  mutate(config => ({ ...config, files: ['main.cjs', 'preload.cjs'] }));
  mutate(config => ({ ...config, extraResources: [{ from: 'desktop/missing', to: 'missing' }] }));
});

test('unsigned built package passes and must not contain update artifacts', t => {
  const fixture = makeFixture(t, { signed: false });
  const summary = checkBuilt({ rootDir: fixture.root, env: CLEAN_ENV, verifySignature: false });
  assert.deepEqual(summary, {
    version: manifest.version, signed: false, updates: 'disabled',
    installer: fixture.installerName, installerBytes: fixture.installer.length, updateMetadata: 'none',
  });
  writeFileSync(path.join(fixture.build, 'latest.yml'), 'version: 0.1.0\n');
  assert.throws(() => checkBuilt({ rootDir: fixture.root, env: CLEAN_ENV, verifySignature: false }), /latest\.yml/);
  rmSync(path.join(fixture.build, 'latest.yml'));
  writeFileSync(path.join(fixture.build, `${fixture.installerName}.blockmap`), 'x');
  assert.equal(checkBuilt({ rootDir: fixture.root, env: CLEAN_ENV, verifySignature: false }).updateMetadata, 'none');
  rmSync(path.join(fixture.build, `${fixture.installerName}.blockmap`));
  writeFileSync(path.join(fixture.app, 'updates.cjs'), 'const { autoUpdater } = require("electron-updater");\n');
  assert.throws(() => checkBuilt({ rootDir: fixture.root, env: CLEAN_ENV, verifySignature: false }), /updates\.cjs/);
});

test('built package check rejects incomplete app, runtime or installer artifacts', t => {
  const fixture = makeFixture(t, { signed: false });
  const check = () => checkBuilt({ rootDir: fixture.root, env: CLEAN_ENV, verifySignature: false });
  rmSync(path.join(fixture.app, 'diagnostics.cjs'));
  assert.throws(check, /diagnostics\.cjs/);
  cpSync(path.join(ROOT, 'desktop', 'diagnostics.cjs'), path.join(fixture.app, 'diagnostics.cjs'));
  rmSync(path.join(fixture.runtime, 'mcp.mjs'));
  assert.throws(check, /mcp\.mjs/);
  writeFileSync(path.join(fixture.runtime, 'mcp.mjs'), 'export {};\n');
  writeFileSync(path.join(fixture.runtime, 'production.mjs'), 'export {};\n');
  assert.throws(check, /desktop request key/);
  writeFileSync(path.join(fixture.runtime, 'production.mjs'), "const header = 'x-spoke-desktop'; const callback = '/__spoke/direct/callback';\n");
  rmSync(path.join(fixture.build, fixture.installerName));
  assert.throws(check, /installer/i);
});

test('signed built package verifies metadata, digest and signer', t => {
  const fixture = makeFixture(t, { signed: true });
  const spawn = okSpawn();
  const summary = checkBuilt({ rootDir: fixture.root, env: SIGNED_ENV, verifySignature: true, spawn });
  assert.equal(summary.signed, true);
  assert.equal(summary.updates, 'configured');
  assert.equal(summary.updateMetadata, 'verified');
  assert.equal(summary.signature, 'valid');
  const unverified = checkBuilt({ rootDir: fixture.root, env: SIGNED_ENV, verifySignature: false });
  assert.equal(unverified.signature, 'unverified');

  const mismatch = (command, args, options) => ({ status: 0, stdout: 'SUBJECT=CN=Someone Else\r\n', stderr: '' });
  assert.throws(() => checkBuilt({ rootDir: fixture.root, env: SIGNED_ENV, verifySignature: true, spawn: mismatch }), /does not match/);
  const invalid = () => ({ status: 1, stdout: 'STATUS=HashMismatch\r\n', stderr: '' });
  assert.throws(() => checkBuilt({ rootDir: fixture.root, env: SIGNED_ENV, verifySignature: true, spawn: invalid }), /not valid/);

  const yml = path.join(fixture.build, 'latest.yml');
  const original = readFileSync(yml, 'utf8');
  writeFileSync(yml, original.replace(/sha512: [A-Za-z0-9+/=]+/, 'sha512: AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'));
  assert.throws(() => checkBuilt({ rootDir: fixture.root, env: SIGNED_ENV, verifySignature: false }), /sha512/);
  writeFileSync(yml, original.replace(/version: .*/, 'version: 9.9.9'));
  assert.throws(() => checkBuilt({ rootDir: fixture.root, env: SIGNED_ENV, verifySignature: false }), /version/);
  writeFileSync(yml, original);
  rmSync(path.join(fixture.build, `${fixture.installerName}.blockmap`));
  assert.throws(() => checkBuilt({ rootDir: fixture.root, env: SIGNED_ENV, verifySignature: false }), /blockmap/);
  rmSync(yml);
  assert.throws(() => checkBuilt({ rootDir: fixture.root, env: SIGNED_ENV, verifySignature: false }), /latest\.yml/);
});

test('latest.yml parser reads electron-builder metadata shapes', () => {
  const parsed = parseLatestYml([
    'version: 0.1.0',
    'files:',
    '  - url: Spoke Setup 0.1.0.exe',
    '    sha512: abc+/=',
    '    size: 1234',
    '  - url: "other.exe"',
    '    sha512: "def"',
    'path: Spoke Setup 0.1.0.exe',
    "sha512: 'abc+/='",
    "releaseDate: '2026-12-18T10:00:00.000Z'",
    '',
  ].join('\r\n'));
  assert.equal(parsed.version, '0.1.0');
  assert.equal(parsed.path, 'Spoke Setup 0.1.0.exe');
  assert.equal(parsed.sha512, 'abc+/=');
  assert.equal(parsed.releaseDate, '2026-12-18T10:00:00.000Z');
  assert.deepEqual(parsed.files, [
    { url: 'Spoke Setup 0.1.0.exe', sha512: 'abc+/=', size: '1234' },
    { url: 'other.exe', sha512: 'def' },
  ]);
});

test('privacy scanner flags credentials and machine paths without echoing values', t => {
  const env = { GITHUB_TOKEN: 'ghp_supersecrettokenvalue1234567890', SPOKE_PUBLISHER: 'CN=Public Publisher', PATH: 'C:\\Windows' };
  const clean = scanText('Spoke v0.1.0\nlatency 12ms\npublisher CN=Public Publisher\n', env);
  assert.deepEqual(clean, []);
  const dirty = [
    'profile C:\\Users\\alice\\AppData\\Local\\Spoke',
    'home /Users/bob/project',
    'Authorization: Bearer abc.def.ghi',
    'token ghp_supersecrettokenvalue1234567890',
    'key AIzaSyA1234567890abcdefghijklmnopqrstuv',
    'key sk-abcdefghijklmnopqrstuvwxyz012345',
    '-----BEGIN PRIVATE KEY-----',
  ].join('\n');
  const findings = scanText(dirty, env);
  const rules = new Set(findings.map(finding => finding.rule));
  for (const rule of ['windows-profile-path', 'posix-profile-path', 'bearer-token', 'github-token', 'google-api-key', 'openai-style-key', 'private-key', 'env:GITHUB_TOKEN']) {
    assert.ok(rules.has(rule), rule);
  }
  assert.equal(JSON.stringify(findings).includes('alice'), false);
  assert.equal(JSON.stringify(findings).includes('supersecret'), false);

  const dir = mkdtempSync(path.join(os.tmpdir(), 'spoke-privacy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'clean.json'), '{"ok":true}');
  writeFileSync(path.join(dir, 'binary.bin'), Buffer.from([0, 1, 2, 3, 67, 58, 92, 85, 115, 101, 114, 115, 92, 97]));
  writeFileSync(path.join(dir, 'leak.txt'), 'path C:\\Users\\alice\\secret\n');
  const results = scanPaths([dir], env, dir);
  assert.equal(results.length, 1);
  assert.equal(results[0].file, 'leak.txt');
  assert.equal(results[0].findings[0].rule, 'windows-profile-path');
});

test('privacy scanner fails closed on oversized files and expands globs', t => {
  const env = {};
  const base = mkdtempSync(path.join(os.tmpdir(), 'spoke-privacy-glob-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(path.join(base, 'smoke-a', 'diagnostics'), { recursive: true });
  mkdirSync(path.join(base, 'smoke-b', 'diagnostics'), { recursive: true });
  writeFileSync(path.join(base, 'smoke-a', 'diagnostics', 'diagnostics.jsonl'), '{"reason":"crashed"}\n');
  writeFileSync(path.join(base, 'smoke-b', 'diagnostics', 'leak.txt'), 'profile C:\\Users\\alice\\AppData\\Local\\Spoke\n');
  assert.deepEqual(scanPaths(['reports', 'desktop/dist/smoke-*/diagnostics'], env, base), []);
  const globbed = scanPaths(['smoke-*/diagnostics'], env, base);
  assert.equal(globbed.length, 1);
  assert.equal(globbed[0].file, path.join('smoke-b', 'diagnostics', 'leak.txt'));
  assert.equal(globbed[0].findings[0].rule, 'windows-profile-path');

  const bigDir = path.join(base, 'big');
  mkdirSync(bigDir);
  const big = path.join(bigDir, 'history.jsonl');
  writeFileSync(big, Buffer.alloc(5 * 1024 * 1024 + 1, 0x61));
  const oversized = scanPaths([bigDir], env, base);
  assert.equal(oversized.length, 1);
  assert.equal(oversized[0].file, path.join('big', 'history.jsonl'));
  assert.deepEqual(oversized[0].findings, [{ rule: 'file-too-large', line: 0 }]);
  const cli = spawnSync(process.execPath, [path.join(ROOT, 'ci', 'privacy.mjs'), bigDir], { encoding: 'utf8' });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /file-too-large/);
});

test('CI workflow and desktop scripts keep the reliability checks wired', () => {
  const workflow = readFileSync(path.join(ROOT, '.github', 'workflows', 'windows.yml'), 'utf8');
  assert.match(workflow, /node ci\/package\.mjs\r?\n/); // Windows checkouts use CRLF
  assert.match(workflow, /node ci\/package\.mjs --built --report reports\/package\.json/);
  assert.match(workflow, /node ci\/privacy\.mjs reports/);
  assert.match(workflow, /if: always\(\)\r?\n\s+run: node ci\/privacy\.mjs reports "desktop\/dist\/smoke-\*\/diagnostics"/);
  assert.ok(workflow.indexOf('node ci/privacy.mjs') < workflow.indexOf('desktop/dist/smoke-*/diagnostics/'));
  assert.match(workflow, /desktop\/dist\/smoke-\*\/diagnostics\//);
  assert.match(workflow, /desktop\/dist\/build\/latest\.yml/);
  assert.match(workflow, /Spoke Setup \*\.exe\.blockmap/);
  const prepare = readFileSync(path.join(ROOT, 'desktop', 'prepare.mjs'), 'utf8');
  assert.match(prepare, /rm\(app, \{ recursive: true, force: true \}\)/);
  assert.match(prepare, /rm\(runtime, \{ recursive: true, force: true \}\)/);
  const smoke = readFileSync(path.join(ROOT, 'desktop', 'smoke.mjs'), 'utf8');
  assert.match(smoke, /USERPROFILE/);
  assert.match(smoke, /FIREWORKS_API_KEY/);
  assert.match(smoke, /SPOKE_MCP_TOKEN/);
  assert.match(smoke, /--keep-profile/);
  assert.match(smoke, /if \(keep \|\| failed\)/);
  const main = readFileSync(path.join(ROOT, 'desktop', 'main.cjs'), 'utf8');
  assert.match(main, /planRecovery/);
  assert.match(main, /render-process-gone/);
  const priorCrashes = main.indexOf("diagnostics.recentEvents(diagnosticsDir(), 'renderer-crash'");
  const currentCrash = main.indexOf("report('renderer-crash'");
  assert.ok(priorCrashes >= 0 && currentCrash >= 0 && priorCrashes < currentCrash);
  assert.match(main, /Restart service/);
  assert.match(main, /Diagnostics folder/);
  assert.match(main, /clearCache/);
  assert.match(main, /loadWithRetry/);
  assert.equal(main.includes('details.message'), false);
  assert.equal(main.includes('error.message'), false);
  const updates = readFileSync(path.join(ROOT, 'desktop', 'updates.cjs'), 'utf8');
  assert.match(updates, /allowPrerelease = false/);
  assert.match(updates, /CHECK_TIMEOUT/);
});
