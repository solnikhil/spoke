import { randomBytes, timingSafeEqual } from 'node:crypto';

const EXIT_PORT_IN_USE = 2;

function matches(header, expected) {
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== 'string') return false;
  const given = Buffer.from(value);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function attach(server) {
  if (!process.send) throw new Error('Desktop server must be started by Spoke.');
  const key = randomBytes(32).toString('hex');
  const expected = Buffer.from(key);
  for (const event of ['request', 'upgrade']) {
    const handlers = server.listeners(event);
    server.removeAllListeners(event);
    server.on(event, (request, stream, head) => {
      const path = typeof request.url === 'string' ? request.url.split('?')[0] : '';
      const callback = event === 'request' && request.method === 'GET' && path === '/__spoke/direct/callback';
      if (!callback && !matches(request.headers['x-spoke-desktop'], expected)) {
        if (event === 'upgrade') stream.destroy();
        else {
          stream.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
          stream.end();
        }
        return;
      }
      delete request.headers['x-spoke-desktop'];
      for (const handler of handlers) handler.call(server, request, stream, head);
    });
  }
  server.once('listening', () => {
    if (typeof process.send === 'function' && process.connected) process.send({ key });
  });
  server.once('error', error => process.exit(error?.code === 'EADDRINUSE' ? EXIT_PORT_IN_USE : 1));
  process.once('disconnect', () => process.exit());
}
