import { createServiceHost } from '@openchamber/sdk';
import { createMonitor } from './monitor';
import { createServer } from './server';

// Entry point run by the OpenChamber host as this extension's local service.
function main(): void {
  const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
  const token = process.env.OPENCHAMBER_SERVICE_TOKEN;
  if (!Number.isInteger(port) || port <= 0 || !token) {
    process.stderr.write('Missing OPENCHAMBER_SERVICE_PORT or OPENCHAMBER_SERVICE_TOKEN\n');
    process.exit(1);
  }

  const host = createServiceHost({ env: process.env });
  const monitor = createMonitor({
    baseUrl: 'http://127.0.0.1:8080',
    onUpdate: (snapshot) => {
      // Push changed snapshots to any open panel frames. No frame is an error we ignore.
      void host.emit('snapshot', snapshot).catch(() => {});
    },
  });
  const server = createServer(monitor, token);

  const shutdown = (): void => {
    monitor.stop();
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  server.listen(port, '127.0.0.1', () => {
    monitor.start();
  });
}

main();
