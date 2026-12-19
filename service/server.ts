import http from 'node:http';
import type { Snapshot } from '../shared/snapshot';
import { buildStatusView } from './status';

// Parse a request target without letting a malformed one throw in the handler.
export function requestPathname(url: string | undefined): string | null {
  try {
    return new URL(url ?? '/', 'http://127.0.0.1').pathname;
  } catch {
    return null;
  }
}

// Request listener shared by createServer and direct handler tests.
export function createRequestHandler(
  monitor: { getSnapshot(): Snapshot },
  token: string,
): http.RequestListener {
  return (req, res) => {
    const sendJson = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    // Every route, including /health, must carry the host-generated bearer.
    if (req.headers.authorization !== `Bearer ${token}`) {
      sendJson(401, {});
      return;
    }

    const pathname = requestPathname(req.url);
    if (pathname === null) {
      sendJson(404, { error: 'not found' });
      return;
    }
    if (req.method === 'GET' && pathname === '/health') {
      sendJson(200, { status: 'ok' });
      return;
    }
    if (req.method === 'GET' && pathname === '/snapshot') {
      sendJson(200, monitor.getSnapshot());
      return;
    }
    if (req.method === 'GET' && pathname === '/status') {
      sendJson(200, buildStatusView(monitor.getSnapshot()));
      return;
    }

    sendJson(404, { error: 'not found' });
  };
}

// Small loopback HTTP API the OpenChamber host proxies panel requests to.
export function createServer(monitor: { getSnapshot(): Snapshot }, token: string): http.Server {
  return http.createServer(createRequestHandler(monitor, token));
}
