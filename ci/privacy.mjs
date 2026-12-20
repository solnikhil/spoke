import { globSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const SECRET_ENV = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PAT)$/i;

const RULES = [
  ['windows-profile-path', /[A-Za-z]:\\Users\\[^\\\s"'<>|]+/i],
  ['posix-profile-path', /\/(?:Users|home)\/[^/\s"'<>]+/],
  ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['bearer-token', /Authorization:\s*Bearer\s+\S+/i],
  ['github-token', /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/],
  ['google-api-key', /\bAIza[0-9A-Za-z_-]{30,}/],
  ['openai-style-key', /\bsk-[A-Za-z0-9_-]{20,}/],
];

export function scanText(text, env = process.env) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    for (const [rule, pattern] of RULES) {
      if (pattern.test(line)) findings.push({ rule, line: index + 1 });
    }
    for (const [name, value] of Object.entries(env)) {
      if (!SECRET_ENV.test(name) || typeof value !== 'string' || value.trim().length < 8) continue;
      if (line.includes(value.trim())) findings.push({ rule: `env:${name}`, line: index + 1 });
    }
  }
  return findings;
}

const GLOB = /[*?[\]{}]/;

export function scanPaths(paths, env = process.env, base = process.cwd()) {
  const results = [];
  const visit = path => {
    let info;
    try {
      info = statSync(path);
    } catch {
      return;
    }
    if (info.isDirectory()) {
      for (const name of readdirSync(path)) visit(join(path, name));
      return;
    }
    if (!info.isFile()) return;
    if (info.size > MAX_FILE_BYTES) {
      // Fail closed: an unscannable file must not pass silently.
      results.push({ file: relative(base, path), findings: [{ rule: 'file-too-large', line: 0 }] });
      return;
    }
    const buffer = readFileSync(path);
    if (buffer.subarray(0, 8192).includes(0)) return;
    const findings = scanText(buffer.toString('utf8'), env);
    if (findings.length) results.push({ file: relative(base, path), findings });
  };
  for (const path of paths) {
    if (GLOB.test(path)) {
      let matches = [];
      try {
        matches = globSync(path, { cwd: base });
      } catch {
        matches = [];
      }
      for (const match of matches.sort()) visit(resolve(base, match));
    } else {
      visit(resolve(base, path));
    }
  }
  return results;
}

function main(argv) {
  if (argv.length === 0) {
    console.error('Usage: node ci/privacy.mjs <path-or-glob...>');
    process.exit(2);
  }
  const results = scanPaths(argv);
  if (results.length === 0) {
    console.log(`Diagnostics privacy check passed for ${argv.length} path(s)`);
    return;
  }
  for (const { file, findings } of results) {
    for (const finding of findings) console.error(`${file}:${finding.line}: ${finding.rule}`);
  }
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main(process.argv.slice(2));
