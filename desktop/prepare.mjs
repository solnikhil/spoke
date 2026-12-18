import { build } from 'esbuild';
import { access, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import config from './builder.cjs';

if (process.platform !== 'win32' || process.arch !== 'x64' || Number(process.versions.node.split('.')[0]) < 24) {
  throw new Error('Build on Windows x64 with the official Node.js 24 or newer runtime.');
}

const app = 'desktop/dist/app';
const runtime = 'desktop/dist/runtime';
const { name, productName, version, description } = JSON.parse(await readFile('package.json', 'utf8'));
const required = ['main.cjs', 'preload.cjs', ...config.files.filter(file => file !== 'updates.cjs')];
for (const file of new Set(required)) await access(join('desktop', file));
await rm(app, { recursive: true, force: true });
await rm(runtime, { recursive: true, force: true });
await mkdir(app, { recursive: true });
await writeFile(join(app, 'package.json'), JSON.stringify({ name, productName, version, description, main: 'main.cjs' }));
for (const file of new Set(config.files.filter(file => file !== 'updates.cjs'))) {
  await cp(join('desktop', file), join(app, file));
}
if (config.publish) {
  await build({
    entryPoints: ['desktop/updates.cjs'], outfile: join(app, 'updates.cjs'),
    platform: 'node', external: ['electron'], bundle: true, format: 'cjs',
  });
}

await build({
  entryPoints: ['production.mjs', 'mcp.mjs'],
  outdir: runtime,
  outExtension: { '.js': '.mjs' },
  target: 'node24',
  platform: 'node',
  bundle: true,
  format: 'esm',
  external: ['@primno/dpapi'],
  banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" },
  plugins: [{
    name: 'desktop-server',
    setup(builder) {
      builder.onLoad({ filter: /[\\/]production\.mjs$/ }, async ({ path }) => ({
        resolveDir: dirname(path),
        contents: `${await readFile(path, 'utf8')}\nimport { attach } from './desktop/server.mjs';\nattach(httpServer);`,
      }));
    },
  }],
});
await cp(process.execPath, join(runtime, 'node.exe'));
for (const file of ['dist', 'localVoice.py', 'node_modules/@primno/dpapi', 'node_modules/node-gyp-build']) {
  await cp(file, join(runtime, file), { recursive: true });
}
for (const file of ['production.mjs', 'mcp.mjs', 'node.exe', 'dist/index.html']) {
  await access(join(runtime, file));
}
console.log(`Spoke desktop prepared: ${config.publish ? 'signed build with update module' : 'unsigned build without update module'}`);
