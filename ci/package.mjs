import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const defaultRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const { buildConfig, releaseSettings } = require('../desktop/releaseConfig.cjs');

const FUSES = {
  runAsNode: false,
  enableNodeOptionsEnvironmentVariable: false,
  enableNodeCliInspectArguments: false,
  enableEmbeddedAsarIntegrityValidation: true,
  onlyLoadAppFromAsar: true,
};

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function sha512(file) {
  return createHash('sha512').update(readFileSync(file)).digest('base64');
}

function unquote(value) {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function parseLatestYml(text) {
  const result = {};
  let section = null;
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    if (indent === 0) {
      current = null;
      if (line.endsWith(':')) {
        section = line.slice(0, -1).trim();
        result[section] = [];
        continue;
      }
      section = null;
      const index = line.indexOf(':');
      if (index > 0) result[line.slice(0, index).trim()] = unquote(line.slice(index + 1));
    } else if (section === 'files') {
      if (line.startsWith('- ')) {
        current = {};
        result.files.push(current);
        const rest = line.slice(2).trim();
        const index = rest.indexOf(':');
        if (index > 0) current[rest.slice(0, index).trim()] = unquote(rest.slice(index + 1));
      } else if (current) {
        const index = line.indexOf(':');
        if (index > 0) current[line.slice(0, index).trim()] = unquote(line.slice(index + 1));
      }
    }
  }
  return result;
}

export function checkConfig(rootDir = defaultRoot, env = process.env, options = {}) {
  const requireBuiltSources = options.requireBuiltSources ?? true;
  const manifest = readJson(join(rootDir, 'package.json'));
  const base = readJson(join(rootDir, 'desktop', 'builder.json'));
  const config = buildConfig(base, env);
  const settings = releaseSettings(env);
  assert.equal(base.appId, 'app.spoke.canvas');
  assert.equal(base.productName, 'Spoke');
  assert.equal(base.asar, true);
  assert.equal(base.npmRebuild, false);
  assert.deepEqual(base.electronFuses, FUSES);
  assert.equal(base.win.target, 'nsis');
  assert.equal(base.win.verifyUpdateCodeSignature, true);
  assert.equal(base.win.icon, 'desktop/spoke.ico');
  assert.equal(base.nsis.oneClick, false);
  assert.equal(base.nsis.perMachine, false);
  assert.equal(base.nsis.allowElevation, false);
  assert.equal(base.publish, null);
  assert.ok(existsSync(join(rootDir, 'desktop', 'spoke.ico')), 'Missing desktop/spoke.ico');
  for (const file of ['main.cjs', 'preload.cjs', 'diagnostics.cjs', 'updates.cjs', 'server.mjs', 'prepare.mjs', 'releaseConfig.cjs', 'smoke.mjs']) {
    assert.ok(existsSync(join(rootDir, 'desktop', file)), `Missing desktop/${file}`);
  }
  assert.equal(manifest.main, 'desktop/main.cjs');
  assert.match(manifest.version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  for (const dependency of ['electron', 'electron-builder', 'electron-updater']) {
    assert.ok(manifest.devDependencies?.[dependency], `Missing devDependency ${dependency}`);
  }
  for (const script of ['desktop:prepare', 'desktop:pack', 'desktop:installer', 'desktop:smoke']) {
    assert.ok(manifest.scripts?.[script], `Missing script ${script}`);
  }
  const mainSource = readFileSync(join(rootDir, 'desktop', 'main.cjs'), 'utf8');
  assert.match(mainSource, /require\('\.\/diagnostics\.cjs'\)/, 'main.cjs must load diagnostics.cjs');
  assert.match(mainSource, /require\('\.\/updates\.cjs'\)/, 'main.cjs must load updates.cjs when packaged');
  assert.match(readFileSync(join(rootDir, 'desktop', 'prepare.mjs'), 'utf8'), /config\.files/, 'prepare.mjs must copy configured files');
  for (const file of base.files) {
    assert.ok(existsSync(join(rootDir, 'desktop', file)), `builder.json lists missing file desktop/${file}`);
  }
  for (const entry of base.extraResources) {
    if (!requireBuiltSources && entry.from.startsWith('desktop/dist/')) continue;
    assert.ok(existsSync(join(rootDir, entry.from)), `Missing extraResource source ${entry.from}`);
  }
  if (!settings.signed) {
    assert.equal(config.publish, null);
    assert.equal(config.forceCodeSigning, undefined);
    assert.ok(!config.files.includes('updates.cjs'));
  } else {
    assert.equal(config.forceCodeSigning, true);
    assert.equal(config.publish.provider, 'generic');
    assert.match(config.publish.url, /^https:\/\//);
    assert.equal(config.win.publisherName, settings.publisher);
    assert.equal(config.win.verifyUpdateCodeSignature, true);
    assert.ok(config.files.includes('updates.cjs'));
  }
  return { manifest, base, config, settings };
}

function verifySignature(installer, publisher, spawn = spawnSync) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$signature = Get-AuthenticodeSignature -LiteralPath $env:SPOKE_VERIFY_FILE',
    'if ($signature.Status -ne "Valid") { Write-Output ("STATUS=" + $signature.Status); exit 1 }',
    'Write-Output ("SUBJECT=" + $signature.SignerCertificate.Subject)',
  ].join('; ');
  const result = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, SPOKE_VERIFY_FILE: installer },
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `Installer signature is not valid: ${(result.stdout || '').trim()}`);
  const subject = (result.stdout || '').split(/\r?\n/).find(line => line.startsWith('SUBJECT='))?.slice(8) ?? '';
  assert.ok(subject.toLowerCase().includes(publisher.toLowerCase()), 'Installer signer does not match SPOKE_PUBLISHER');
  return subject;
}

export function checkBuilt(options = {}) {
  const rootDir = options.rootDir ?? defaultRoot;
  const env = options.env ?? process.env;
  const verifySigner = options.verifySignature ?? process.platform === 'win32';
  const spawn = options.spawn ?? spawnSync;
  const { manifest, config, settings } = checkConfig(rootDir, env, { requireBuiltSources: false });
  const dist = join(rootDir, 'desktop', 'dist');
  const appDir = join(dist, 'app');
  const buildDir = join(dist, 'build');
  const unpacked = join(buildDir, 'win-unpacked');
  const resources = join(unpacked, 'resources');
  const runtime = join(resources, 'runtime');

  const appManifest = readJson(join(appDir, 'package.json'));
  assert.equal(appManifest.name, manifest.name);
  assert.equal(appManifest.productName, manifest.productName);
  assert.equal(appManifest.version, manifest.version);
  assert.equal(appManifest.main, 'main.cjs');
  for (const file of config.files) {
    assert.ok(existsSync(join(appDir, file)), `Prepared app is missing ${file}`);
  }
  const hasUpdater = existsSync(join(appDir, 'updates.cjs'));
  assert.equal(hasUpdater, settings.signed, settings.signed ? 'Signed build is missing updates.cjs' : 'Unsigned build must not include updates.cjs');
  if (hasUpdater) assert.match(readFileSync(join(appDir, 'updates.cjs'), 'utf8'), /autoUpdater/, 'updates.cjs must bundle electron-updater');
  const mainPrepared = readFileSync(join(appDir, 'main.cjs'), 'utf8');
  assert.match(mainPrepared, /diagnostics\.cjs/);
  assert.match(mainPrepared, /updates\.cjs/);

  assert.ok(existsSync(join(unpacked, 'Spoke.exe')), 'Missing unpacked Spoke.exe');
  assert.ok(existsSync(join(resources, 'app.asar')), 'Missing resources/app.asar');
  for (const file of ['production.mjs', 'mcp.mjs', 'node.exe', 'dist/index.html', 'localVoice.py', 'node_modules/@primno/dpapi']) {
    assert.ok(existsSync(join(runtime, file)), `Missing packaged runtime file ${file}`);
  }
  const server = readFileSync(join(runtime, 'production.mjs'), 'utf8');
  assert.match(server, /x-spoke-desktop/, 'Packaged service must enforce the desktop request key');
  assert.match(server, /__spoke\/direct\/callback/, 'Packaged service must keep the direct callback exception');

  const installerName = `Spoke Setup ${manifest.version}.exe`;
  const installer = join(buildDir, installerName);
  assert.ok(existsSync(installer), `Missing installer ${installerName}`);
  const files = readdirSync(buildDir);
  const summary = {
    version: manifest.version,
    signed: settings.signed,
    updates: settings.signed ? 'configured' : 'disabled',
    installer: installerName,
    installerBytes: readFileSync(installer).length,
  };

  if (!settings.signed) {
    assert.ok(!files.includes('latest.yml'), 'Unsigned build must not contain latest.yml');
    summary.updateMetadata = 'none';
    return summary;
  }

  assert.ok(files.includes('latest.yml'), 'Signed build is missing latest.yml');
  assert.ok(files.includes(`${installerName}.blockmap`), 'Signed build is missing the installer blockmap');
  const latest = parseLatestYml(readFileSync(join(buildDir, 'latest.yml'), 'utf8'));
  assert.equal(latest.version, manifest.version, 'latest.yml version must match package.json');
  const listed = Array.isArray(latest.files) && latest.files.length > 0 ? latest.files : [{ url: latest.path, sha512: latest.sha512, size: latest.size }];
  const primary = listed.find(entry => entry.url === installerName);
  assert.ok(primary, `latest.yml must list ${installerName}`);
  assert.equal(primary.sha512, sha512(installer), 'latest.yml sha512 does not match the installer');
  if (primary.size !== undefined && primary.size !== '') assert.equal(Number(primary.size), summary.installerBytes, 'latest.yml size does not match the installer');
  assert.equal(latest.path ?? installerName, installerName);
  if (latest.sha512) assert.equal(latest.sha512, primary.sha512);
  summary.updateMetadata = 'verified';
  if (verifySigner) {
    verifySignature(installer, config.win.publisherName, spawn);
    summary.signature = 'valid';
  } else {
    summary.signature = 'unverified';
  }
  return summary;
}

export function formatSummary({ settings, built }) {
  const lines = [
    `Signing: ${settings.signed ? 'forced (certificate publisher configured)' : 'not configured (unsigned build)'}`,
    `Updates: ${settings.signed ? 'configured (generic HTTPS feed)' : 'disabled (updates.cjs omitted)'}`,
  ];
  if (built) {
    lines.push(`Installer: ${built.installer} (${built.installerBytes} bytes)`);
    lines.push(`Update metadata: ${built.updateMetadata}`);
    if (built.signature) lines.push(`Signature: ${built.signature}`);
  }
  return lines.join('\n');
}

function main(argv) {
  const built = argv.includes('--built');
  const rootIndex = argv.indexOf('--root');
  const rootDir = rootIndex >= 0 ? resolve(argv[rootIndex + 1]) : defaultRoot;
  const reportIndex = argv.indexOf('--report');
  const report = reportIndex >= 0 ? resolve(argv[reportIndex + 1]) : null;
  const verifySigner = !argv.includes('--no-signature');
  // Before a build, desktop/dist does not exist yet; checkBuilt verifies the built outputs with --built.
  const { settings } = checkConfig(rootDir, process.env, { requireBuiltSources: built });
  const summary = built ? checkBuilt({ rootDir, verifySignature: verifySigner }) : null;
  console.log(formatSummary({ settings, built: summary }));
  if (report) writeFileSync(report, `${JSON.stringify({ signed: settings.signed, updates: settings.signed ? 'configured' : 'disabled', ...summary }, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`Desktop package check failed: ${error.message}`);
    process.exit(1);
  }
}
