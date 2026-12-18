import assert from 'node:assert/strict';
import { readFileSync, appendFileSync } from 'node:fs';

const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
const { version } = manifest;
assert.equal(typeof version, 'string');
assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
for (const entry of [lock, lock.packages['']]) {
  assert.equal(entry.name, manifest.name);
  assert.equal(entry.version, version, 'package-lock.json must match package.json');
}
if (process.env.GITHUB_REF_TYPE === 'tag') {
  assert.equal(process.env.GITHUB_REF_NAME, `v${version}`, 'Release tag must match package.json');
}
console.log(`Spoke v${version}`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`);
