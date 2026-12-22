# llama-swap Monitor

An OpenChamber extension that monitors a local llama-swap inference service. The rail panel shows the loaded model, live throughput, GPU use, and recent requests. A Work Status section shows a summary beside the chat. The extension is monitoring-only: it has no load, unload, restart, or configuration controls.

## Preview

![llama-swap Monitor rail panel](media/panel_preview.webp)

![llama-swap Work Status section](media/work_status_preview.webp)

## Features

- **Rail panel**: one theme-aware panel with:
  - a header and status block for the loaded model or idle state
  - a strip for in-flight requests, or `Nothing in flight`
  - a throughput card with a source pill, live decode rate, prompt rate, live sample chart, processing/deferred counts, and token totals
  - a GPU card with device name, utilization, VRAM bar, temperature, fan, and a `GPU monitor paused` state
  - a recent requests list with status pills and full request details at narrow widths
- **Live throughput chart**: samples come from llama-server metrics and use a zero-based scale. The chart stays flat at zero while a loaded model is idle, and it clears when no model is loaded.
- **Idle-aware polling**: background requests to llama-swap run only while a model is running. A persistent SSE connection handles wake-ups, so no model means no repeated API polling.
- **Work Status section**: OpenChamber draws it from `GET /status`. It shows Model, Throughput, and GPU, plus a Requests row when activity is non-zero.
- **Weights size**: exact on-disk size of loaded model weights, shown as a rail chip and in Work Status.
- **Local-only service**: the service binds to `127.0.0.1`, requires bearer authentication on every route, and declares no `exec` or socket permissions.

## Requirements

- OpenChamber `>=2.10.2` (extension `apiVersion: 1`, `@openchamber/sdk` `2.10.2`).
- llama-swap reachable at `http://127.0.0.1:8080`.
- llama-server started with `--metrics` for live throughput gauges. Without metrics, throughput uses the last completed request from activity, and the chart uses recent-request decode values.
- Bun for building and testing.

## Install

In OpenChamber, open **Settings -> Extensions** and add `https://github.com/rorotheworld/openchamber-llama-swap`, or use the install link below. Approve the local service when prompted. The service is needed for llama-swap API access and push updates.

[Install llama-swap Monitor](openchamber://extensions/install?url=https%3A%2F%2Fgithub.com%2Frorotheworld%2Fopenchamber-llama-swap)

After enabling, the llama icon opens the rail panel. The `llama-swap` Work Status section can be shown or hidden from the Work Status section chooser.

## llama-swap configuration

For live throughput, add `--metrics` to each llama-server model command in llama-swap's `config.yaml`:

```yaml
cmd: |
  ${llamaServer} --port ${PORT} --metrics
```

Restart llama-swap after editing the config so the updated model commands take effect.

The extension reads data from llama-swap's local HTTP API:

- `GET /api/version`, `GET /running`, `GET /v1/models`
- `GET /api/metrics/activity?limit=25`
- `GET /api/performance` for GPU series, device name, and `waitingForModel` monitor names
- SSE `GET /api/events` for `modelStatus`, `activity`, and `inflight` events
- Each running model's `${proxy}/metrics` for llama-server Prometheus gauges

## Polling and live behavior

- The service performs one initial refresh when it starts.
- While at least one model is running, the service polls every 2 seconds. It polls hardware every 10 seconds.
- When no model is running, repeated polling stops. The persistent SSE stream remains open. `modelStatus` and `activity` events wake a refresh, and `modelStatus` changes start or stop the active poll timer.
- The panel does not poll. It fetches `/snapshot` once, then renders `snapshot` service events.
- Work Status uses `statusSection.source` with a 5-second interval while visible. `GET /status` reads the cached snapshot and does not call llama-swap.
- Deferred monitor state (`waitingForModel` names, such as a GPU performance monitor) is shown as `GPU monitor paused until a model loads`, not as a queued request.

## Development

```sh
bun install
bun test
bun run build
bun run check
```

- `bun run build` bundles `panel/main.js` and `service/main.js`. Both built files are committed, so rebuild them after source changes.
- `bun run check` runs tests and `openchamber-guest-check`.
- Commit built bundles with their source changes. Keep `node_modules/` out of Git.

## Project layout

- `package.json`: extension manifest (`panel`, `statusSection`, `service`), SDK dependency, and scripts.
- `shared/snapshot.ts`: snapshot contract shared by the panel and service.
- `shared/format.ts`: shared formatter that prints two byte values in the same unit.
- `service/main.ts`: service entry point.
- `service/monitor.ts`: polling, SSE handling, adaptive refresh, and snapshot publication.
- `service/server.ts`: authenticated loopback routes: `/health`, `/snapshot`, `/status`.
- `service/status.ts`: Work Status rows built from the cached snapshot.
- `service/derive.ts`: pure parsers for activity, performance, metrics, and in-flight data.
- `panel/index.html`, `panel/main.ts`, `panel/view.ts`, `panel/format.ts`: rail panel markup and rendering helpers.
- `media/`: preview images used in this README.

## Limits

- Monitoring only; no model or service controls.
- llama-swap base URL is fixed to `http://127.0.0.1:8080`.
- The extension delegates CPU and RAM to the OpenChamber Resource Monitor extension. Its hardware card shows only the GPU.
- One extension per repository; the manifest is at the repository root.
- VS Code does not load OpenChamber extensions.
