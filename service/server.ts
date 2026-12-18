import http from 'node:http';
import type { Snapshot } from '../shared/snapshot';

// Small loopback HTTP API the OpenChamber host proxies panel requests to.
export function createServer(monitor: { getSnapshot(): Snapshot }, token: string): http.Server {
  return http.createServer((req, res) => {
    const sendJson = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    // Every route, including /health, must carry the host-generated bearer.
    if (req.headers.authorization !== `Bearer ${token}`) {
      sendJson(401, {});
      return;
    }

    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (req.method === 'GET' && pathname === '/health') {
      sendJson(200, { status: 'ok' });
      return;
    }
    if (req.method === 'GET' && pathname === '/snapshot') {
      sendJson(200, monitor.getSnapshot());
      return;
    }

    sendJson(404, { error: 'not found' });
  });
}
