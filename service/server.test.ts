import { expect, test } from 'bun:test';
import type { AddressInfo } from 'node:net';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRequestHandler, createServer, requestPathname } from './server';
import type { Snapshot } from '../shared/snapshot';

const snapshot: Snapshot = {
  ok: true, error: null, polledAt: 123, version: 'v284', running: [],
  models: { loaded: 0, total: 0 }, waitingForModel: [], inflight: [],
  throughput: { source: 'none', decodeTps: null, promptTps: null, processing: null, deferred: null },
  totals: { input: 0, output: 0, cache: 0 }, sparkline: [], hardware: null, recent: [],
};

test('server requires the bearer on health and serves snapshot', async () => {
  const server = createServer({ getSnapshot: () => snapshot }, 'secret');
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  try {
    expect((await fetch(`${base}/health`)).status).toBe(401);
    expect((await fetch(`${base}/snapshot`)).status).toBe(401);
    const health = await fetch(`${base}/health`, { headers: { Authorization: 'Bearer secret' } });
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok' });
    const snap = await fetch(`${base}/snapshot`, { headers: { Authorization: 'Bearer secret' } });
    expect(snap.status).toBe(200);
    expect(await snap.json()).toEqual(snapshot);
    expect((await fetch(`${base}/status`)).status).toBe(401);
    const status = await fetch(`${base}/status`, { headers: { Authorization: 'Bearer secret' } });
    expect(status.status).toBe(200);
    const statusBody = await status.json() as { rows: Array<{ id: string; label: string }> };
    expect(statusBody.rows.map((row) => row.id)).toEqual(['model', 'throughput', 'gpu']);
    expect(statusBody.rows[0].label).toBe('Model');
    expect((await fetch(`${base}/snapshot`, { method: 'POST', headers: { Authorization: 'Bearer secret' } })).status).toBe(404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('requestPathname returns null for malformed targets', () => {
  expect(requestPathname('/snapshot?x=1')).toBe('/snapshot');
  expect(requestPathname('/health')).toBe('/health');
  expect(requestPathname('//[')).toBeNull();
  expect(requestPathname(undefined)).toBe('/');
});

test('request handler returns 404 for malformed authenticated target', () => {
  const handler = createRequestHandler({ getSnapshot: () => snapshot }, 'secret');
  const run = (headers: Record<string, string>, url: string) => {
    let status = 0;
    let body = '';
    const req = { url, method: 'GET', headers } as unknown as IncomingMessage;
    const res = {
      writeHead(nextStatus: number) { status = nextStatus; },
      end(chunk?: unknown) { if (chunk !== undefined) body += String(chunk); },
    } as unknown as ServerResponse;
    handler(req, res);
    return { status, body };
  };

  expect(run({}, '//[')).toEqual({ status: 401, body: '{}' });
  expect(run({ authorization: 'Bearer secret' }, '//[')).toEqual({
    status: 404,
    body: '{"error":"not found"}',
  });
});
