import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { serverPlugins } from './serverPlugins.ts';

const root = import.meta.dirname;
const port = Number(process.env.SPOKE_PORT ?? 5184);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SPOKE_PORT');
const types = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
}));
const files = new Map([['/', 'index.html'], ['/index.html', 'index.html'], ['/pcm.js', 'pcm.js']]);
for (const file of await readdir(join(root, 'dist/assets'))) {
  if (types.has(extname(file))) files.set(`/assets/${file}`, `assets/${file}`);
}
const stack = [];
const httpServer = createServer((req, res) => {
  const fail = code => {
    if (!res.headersSent) res.writeHead(code);
    res.end();
  };
  if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) return fail(403);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  let i = 0;
  const next = error => {
    if (error) return fail(500);
    const middleware = stack[i++];
    if (middleware) return middleware(req, res, next);
    const file = files.get(req.url.split('?')[0]);
    if (!file) return fail(404);
    if (!['GET', 'HEAD'].includes(req.method)) return fail(405);
    readFile(join(root, 'dist', file)).then(data => {
      res.writeHead(200, {
        'Content-Type': types.get(extname(file)),
        'Content-Length': data.length,
        'Cache-Control': file.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    }, () => fail(500));
  };
  next();
});
for (const plugin of serverPlugins()) {
  plugin.configResolved?.({ root });
  plugin.configurePreviewServer({ httpServer, middlewares: { use: handler => stack.push(handler) } });
}
httpServer.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${port} is already in use. Close the other Spoke server first.` : error.message);
  process.exitCode = 1;
});
httpServer.listen(port, '127.0.0.1', () => console.log(`Spoke: http://127.0.0.1:${port}`));
