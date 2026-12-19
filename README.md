# llama-swap Monitor

An OpenChamber extension for watching the local llama-swap inference service from the panel rail and Work Status panel. It is monitoring-only: there are no load, unload, restart, or configuration controls.

## Features

- **Single rail panel** with a calm, theme-aware layout:
  - header and hero status for the loaded model or idle state
  - compact live strip for in-flight requests, or `Nothing in flight`
  - throughput card with source pill, live decode rate, prompt rate, live sample chart, processing/deferred counts, and token totals
  - GPU card with device name, utilization, VRAM bar, temperature, fan, and a clear `GPU monitor paused` state
  - recent requests list with status pills and full request details at narrow widths
- **Live throughput samples** from llama-server metrics, plotted on a zero-based scale. The chart is flat at zero while a loaded model is idle and clears when no model is loaded.
- **Adaptive idle polling**: background requests to llama-swap run only while a model is running. A persistent SSE connection handles wake-ups, so no model means no repeated API polling.
- **Work Status section** drawn by OpenChamber from `GET /status`, showing Model, Throughput, GPU, and an optional Requests row when activity is non-zero.
- **Local-only service**: loopback binding on `127.0.0.1`, bearer authentication on every route, no `exec` or socket permissions.

## Requirements

- OpenChamber `>=2.10.2` (extension `apiVersion: 1`, `@openchamber/sdk` `2.10.2`).
- llama-swap reachable at `http://127.0.0.1:8080`.
- llama-server started with `--metrics` for live throughput gauges. Without metrics, throughput falls back to the last completed request from activity and the chart uses recent-request decode values.
- Bun for building and testing.

## Install

In OpenChamber, open **Settings -> Extensions** and add this repository folder or Git URL. Approve the local service when prompted; the service is needed for llama-swap API access and push updates.

On this machine the project folder is `C:\Sources\rorotheworld\openchamber-llama-swap`:

[Install llama-swap Monitor](openchamber://extensions/install?path=C%3A%2FSources%2Frorotheworld%2Fopenchamber-llama-swap)

After enabling, the `cpu` icon opens the rail panel. The `llama-swap` Work Status section can be shown or hidden from the Work Status section chooser.

## llama-swap configuration

For live throughput, add `--metrics` to each llama-server model command in llama-swap's `config.yaml`:

```yaml
cmd: |
  ${llamaServer} --port ${PORT} --metrics
```

Restart llama-swap after editing the config. On the development machine this was applied to all seven models.

Data comes from llama-swap's local HTTP API:

- `GET /api/version`, `GET /running`, `GET /v1/models`
- `GET /api/metrics/activity?limit=25`
- `GET /api/performance` for GPU series, device name, and `waitingForModel` monitor names
- SSE `GET /api/events` for `modelStatus`, `activity`, and `inflight` events
- Each running model's `${proxy}/metrics` for llama-server Prometheus gauges

## Polling and live behavior

- The service performs one initial refresh when it starts.
- While at least one model is running it polls every 2 seconds (hardware every 10 seconds).
- When no model is running, repeated polling stops. The persistent SSE stream remains open; `modelStatus` and `activity` events wake a refresh, and `modelStatus` changes start or stop the active poll timer.
- The panel does not poll: it fetches `/snapshot` once and renders `snapshot` service events afterward.
- Work Status uses `statusSection.source` with a 5-second interval while visible; `GET /status` reads the cached snapshot and does not call llama-swap.
- Deferred monitor state (`waitingForModel` names such as `d3dkmt`) is shown as `GPU monitor paused until a model loads`, not as a queued request.

## Development

```powershell
bun install
bun test
bun run build
bun run check
```

- `bun run build` bundles `panel/main.js` and `service/main.js`; both built files are committed and must be rebuilt after source changes.
- `bun run check` runs tests and `openchamber-guest-check`.
- Commit built bundles with their source changes. Keep `node_modules/` out of Git.

## Project layout

- `package.json`: manifest (`panel`, `statusSection`, `service`), SDK dependency, scripts.
- `shared/snapshot.ts`: panel/service snapshot contract.
- `shared/format.ts`: shared byte-pair formatting.
- `service/main.ts`: service entry point.
- `service/monitor.ts`: polling, SSE handling, adaptive refresh, snapshot publication.
- `service/server.ts`: authenticated loopback routes: `/health`, `/snapshot`, `/status`.
- `service/status.ts`: Work Status rows from the cached snapshot.
- `service/derive.ts`: pure activity, performance, metrics, and inflight parsers.
- `panel/index.html`, `panel/main.ts`, `panel/view.ts`, `panel/format.ts`: rail panel and rendering helpers.

## Limits

- Monitoring only; no model or service controls.
- llama-swap base URL is fixed to `http://127.0.0.1:8080`.
- CPU and RAM are delegated to the OpenChamber Resource Monitor extension; this extension's hardware card is GPU-only.
- One extension per repository; the manifest is at the repository root.
- VS Code does not load OpenChamber extensions.
