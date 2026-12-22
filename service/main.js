// node_modules/@openchamber/sdk/dist/scrollbar-style.js
var GUEST_SCROLLING_ATTRIBUTE = "data-oc-scrolling";
var GUEST_SCROLLBAR_CSS = `
:root {
  /* Quiet at rest like the app's own thumbs; hover gives a clear grab target. */
  --oc-scrollbar-thumb: color-mix(in srgb, var(--oc-muted, currentColor) 18%, transparent);
  --oc-scrollbar-thumb-hover: color-mix(in srgb, var(--oc-muted, currentColor) 36%, transparent);
  scrollbar-gutter: stable;
}
* {
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}
:hover, [${GUEST_SCROLLING_ATTRIBUTE}] {
  scrollbar-color: var(--oc-scrollbar-thumb) transparent;
}
/* Chromium's standard scrollbar properties otherwise override its pseudo-elements. */
@supports selector(::-webkit-scrollbar) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-width: auto; scrollbar-color: auto; }
  ::-webkit-scrollbar { width: 6px; height: 6px; background: transparent; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 999px;
    min-width: 24px;
    min-height: 24px;
  }
  :hover::-webkit-scrollbar-thumb, [${GUEST_SCROLLING_ATTRIBUTE}]::-webkit-scrollbar-thumb { background: var(--oc-scrollbar-thumb); }
  ::-webkit-scrollbar-thumb:hover { background: var(--oc-scrollbar-thumb-hover); }
  ::-webkit-scrollbar-corner { background: transparent; }
  ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
}
@media (forced-colors: active) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-color: auto; }
  ::-webkit-scrollbar-thumb, ::-webkit-scrollbar-thumb:hover { background: CanvasText; }
}
`;
function installGuestScrollbarActivity(doc) {
  const root = doc.documentElement;
  if (root.hasAttribute("data-oc-scrollbar-activity"))
    return;
  root.setAttribute("data-oc-scrollbar-activity", "");
  const timers = new WeakMap;
  doc.addEventListener("scroll", (event) => {
    const target = event.target === doc ? root : event.target;
    if (!(target instanceof Element))
      return;
    if (!target.hasAttribute("data-oc-scrolling"))
      target.setAttribute("data-oc-scrolling", "");
    const pending = timers.get(target);
    if (pending !== undefined)
      clearTimeout(pending);
    timers.set(target, setTimeout(() => {
      timers.delete(target);
      target.removeAttribute("data-oc-scrolling");
    }, 1000));
  }, { capture: true, passive: true });
}
var GUEST_SCROLLBAR_SCRIPT = `(${installGuestScrollbarActivity.toString()})(document);`;
// node_modules/@openchamber/sdk/dist/manifest.js
var GUEST_PROVIDER_LOGO_BYTES_MAX = 1024 * 1024;
var TRACKER_URL_TOKENS = ["{id}", "{segment}", "{segments+}"];
var TRACKER_URL_TOKEN_SET = new Set(TRACKER_URL_TOKENS);
// node_modules/@openchamber/sdk/dist/session-events.js
var GUEST_SESSION_EVENT_TYPES = [
  "turn-finished",
  "turn-failed",
  "permission-asked",
  "question-asked",
  "turn-started",
  "session-created",
  "session-archived",
  "session-deleted"
];
var SESSION_EVENTS_IDLE_MS = 10 * 60000;
var EVENT_TYPES = new Set(GUEST_SESSION_EVENT_TYPES);
// node_modules/@openchamber/sdk/dist/service-host.js
var SERVICE_HOST_PATH = "/service/call";
var OPENCHAMBER_HOST_CALLBACK_URL_ENV = "OPENCHAMBER_HOST_CALLBACK_URL";
var SERVICE_HOST_TIMEOUT_MS = 30000;
var SERVICE_SCHEDULE_IDLE_MS = 10 * 60000;
var MENTIONS_IDLE_MS = 10 * 60000;
class ServiceHostError extends Error {
  code;
  status;
  constructor(message, code, status) {
    super(message);
    this.name = "ServiceHostError";
    this.code = code;
    this.status = status;
  }
}
var createServiceHost = ({ env }) => {
  const call = async (method, input) => {
    const base = env[OPENCHAMBER_HOST_CALLBACK_URL_ENV];
    const token = env.OPENCHAMBER_SERVICE_TOKEN;
    if (!base || !token)
      throw new ServiceHostError("This service was not started by OpenChamber.", "HOST_UNAVAILABLE", 0);
    let response;
    try {
      response = await fetch(`${base.replace(/\/+$/, "")}${SERVICE_HOST_PATH}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ method, input }),
        signal: AbortSignal.timeout(SERVICE_HOST_TIMEOUT_MS)
      });
    } catch {
      throw new ServiceHostError("OpenChamber did not answer.", "HOST_UNAVAILABLE", 0);
    }
    const body = await response.json().catch(() => null);
    if (response.ok && body?.result !== undefined)
      return body.result;
    throw new ServiceHostError(body?.error?.message ?? `OpenChamber answered HTTP ${response.status}.`, body?.error?.code ?? "HOST_UNAVAILABLE", response.status);
  };
  return {
    sessions: {
      start: (input) => call("sessions.start", input),
      send: (sessionId, prompt) => call("sessions.send", { sessionId, prompt }),
      retry: (sessionId) => call("sessions.retry", { sessionId }),
      status: (sessionId) => call("sessions.status", { sessionId }),
      lastReply: (sessionId) => call("sessions.lastReply", { sessionId }),
      stop: (sessionId) => call("sessions.stop", { sessionId }),
      answerPermission: (sessionId, requestId, answer) => call("sessions.answerPermission", { sessionId, requestId, ...answer }),
      answerForm: (sessionId, formId, values, message) => call("sessions.answerForm", { sessionId, formId, values, ...message === undefined ? {} : { message } })
    },
    setInstructions: (directory, text) => call("instructions.set", { directory, text }),
    emit: (topic, data) => call("panels.emit", { topic, data }),
    readSettings: () => call("settings.read", {}).then(({ settings }) => settings),
    readLocale: () => call("locale.read", {}).then(({ locale }) => locale),
    opencodePlugin: {
      getOptions: () => call("opencodePlugin.getOptions", {}),
      setOptions: (options, update) => {
        const input = { options };
        if (update?.unset !== undefined)
          input.unset = update.unset;
        if (update?.replace !== undefined)
          input.replace = update.replace;
        return call("opencodePlugin.setOptions", input);
      }
    },
    needsConfiguration: (message) => call("status.set", { needsConfiguration: message }),
    setMark: (target, mark) => call("marks.set", { target, mark }),
    notify: (input) => call("notifications.send", input),
    providerAccounts: {
      list: () => call("providerAccounts.list", {}).then(({ providers }) => providers),
      activate: (input) => call("providerAccounts.activate", input)
    }
  };
};
// node_modules/@openchamber/sdk/dist/file-editor.js
var patternExpressions = new Map;
// node_modules/@openchamber/sdk/dist/opencode-plugin.js
var RESERVED_OPTION_KEYS = new Set(["prototype", "constructor"]);
// node_modules/@openchamber/sdk/dist/contract.js
var GUEST_FILE_STAT_KINDS = ["file", "directory", "other", "missing"];
var GUEST_GENERATE_LATE_KEEP_MS = 60 * 60000;
var HOST_REQUEST_ERROR_CODES = [
  "HOST_UNAVAILABLE",
  "HOST_TIMEOUT",
  "HOST_REJECTED",
  "DISCONNECTED",
  "DISABLED",
  "BAD_PATH",
  "NO_INTEGRATION",
  "NO_SERVICE",
  "SERVICE_FAILED",
  "REQUEST_FAILED",
  "RESPONSE_TOO_LARGE",
  "NO_SESSION",
  "SESSION_BUSY",
  "NOT_GRANTED",
  "NO_DIRECTORY",
  "NOT_FOUND",
  "FILE_TOO_LARGE",
  "DENIED",
  "NO_MODEL",
  "MODEL_FAILED",
  "TOO_MANY_NOTIFICATIONS",
  "UNSUPPORTED"
];
var SERVICE_STATUS_VALUES = ["stopped", "starting", "ready", "failed"];
var hostRequestErrorCodeSet = new Set(HOST_REQUEST_ERROR_CODES);
var serviceStatusSet = new Set(SERVICE_STATUS_VALUES);
var fileStatKindSet = new Set(GUEST_FILE_STAT_KINDS);
var HOST_PUSH_TYPES = new Set([
  "workspace",
  "shells",
  "knowledge",
  "workflow-runs",
  "ready",
  "directory",
  "session",
  "connection",
  "settings",
  "opencode-plugin-options",
  "session-lifecycle",
  "item",
  "resolve",
  "action",
  "service-event",
  "status-control-event",
  "popover-closed",
  "file-open",
  "file-snapshot",
  "file-saved",
  "generate-late",
  "microphone-audio",
  "microphone-ended"
]);
// node_modules/@openchamber/sdk/dist/service-providers.js
var BROWSER_CONTROL_ACTIONS = [
  "browser.open",
  "browser.snapshot",
  "browser.click",
  "browser.type",
  "browser.select",
  "browser.scroll",
  "browser.back",
  "browser.forward",
  "browser.inspect",
  "browser.capture",
  "browser.resize",
  "browser.close"
];
var BROWSER_PROVIDER_IDLE_MS = 10 * 60000;
var CONTROL_ACTIONS = new Set(BROWSER_CONTROL_ACTIONS);
var SOURCE_CONTROL_PROVIDER_IDLE_MS = 10 * 60000;
var NOTIFICATIONS_PROVIDER_IDLE_MS = 10 * 60000;
var TRACKER_PROVIDER_IDLE_MS = 10 * 60000;
var QUOTA_PROVIDER_IDLE_MS = 10 * 60000;
// node_modules/@openchamber/sdk/dist/service-surface.js
var SURFACE_CONTROLLERS = ["none", "agent", "user"];
var CONTROLLERS = new Set(SURFACE_CONTROLLERS);
// service/monitor.ts
import { stat } from "node:fs/promises";

// service/derive.ts
function isObject(value) {
  return typeof value === "object" && value !== null;
}
function asString(value) {
  return typeof value === "string" ? value : "";
}
function asNonNegativeNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}
function asOptionalRate(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}
function asId(value) {
  if (typeof value === "number" && Number.isFinite(value))
    return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed))
      return parsed;
  }
  return 0;
}
function summarizeActivity(payload, limit = 25) {
  const rows = isObject(payload) && Array.isArray(payload.data) ? payload.data : [];
  const recent = rows.slice(0, Math.max(0, limit)).map((row) => {
    const item = isObject(row) ? row : {};
    const tokens = isObject(item.tokens) ? item.tokens : {};
    return {
      id: asId(item.id),
      timestamp: asString(item.timestamp),
      model: asString(item.model),
      task: asString(item.task),
      path: asString(item.req_path),
      status: asNonNegativeNumber(item.resp_status_code),
      inputTokens: asNonNegativeNumber(tokens.input_tokens),
      outputTokens: asNonNegativeNumber(tokens.output_tokens),
      cacheTokens: asNonNegativeNumber(tokens.cache_tokens),
      decodeTps: asOptionalRate(tokens.tokens_per_second),
      promptTps: asOptionalRate(tokens.prompt_per_second),
      durationMs: asNonNegativeNumber(item.duration_ms)
    };
  });
  const totals = recent.reduce((sum, item) => ({
    input: sum.input + item.inputTokens,
    output: sum.output + item.outputTokens,
    cache: sum.cache + item.cacheTokens
  }), { input: 0, output: 0, cache: 0 });
  const sparkline = [...recent].reverse().map((item) => item.decodeTps).filter((value) => value !== null);
  const newestMeasured = recent.find((item) => item.decodeTps !== null || item.promptTps !== null);
  const fallback = {
    decodeTps: newestMeasured?.decodeTps ?? null,
    promptTps: newestMeasured?.promptTps ?? null
  };
  return { recent, totals, sparkline, fallback };
}
function toInflightRecord(raw, nowMs, existingMap) {
  if (!isObject(raw))
    return null;
  const id = typeof raw.id === "string" && raw.id !== "" ? raw.id : "";
  if (!id)
    return null;
  const parsedStartedAt = typeof raw.timestamp === "string" ? Date.parse(raw.timestamp) : Number.NaN;
  const existing = existingMap?.get(id);
  return {
    id,
    model: asString(raw.model),
    method: asString(raw.method),
    path: asString(raw.req_path),
    startedAt: Number.isFinite(parsedStartedAt) ? parsedStartedAt : existing?.startedAt ?? nowMs,
    respBytes: asNonNegativeNumber(raw.resp_bytes)
  };
}
function sameInflightRecord(a, b) {
  return a.id === b.id && a.model === b.model && a.method === b.method && a.path === b.path && a.startedAt === b.startedAt && a.respBytes === b.respBytes;
}
function applyInflightEvent(map, payload, nowMs) {
  if (!isObject(payload))
    return false;
  if (payload.operation === "snapshot") {
    const rawRequests = payload.requests;
    if (rawRequests !== undefined && !Array.isArray(rawRequests))
      return false;
    const next = new Map;
    const requests = Array.isArray(rawRequests) ? rawRequests : [];
    for (const raw of requests) {
      const record = toInflightRecord(raw, nowMs, map);
      if (record)
        next.set(record.id, record);
    }
    if (next.size === map.size) {
      let same = true;
      for (const [id, record] of next) {
        const current = map.get(id);
        if (!current || !sameInflightRecord(current, record)) {
          same = false;
          break;
        }
      }
      if (same)
        return false;
    }
    map.clear();
    for (const [id, record] of next)
      map.set(id, record);
    return true;
  }
  if (payload.operation === "upsert") {
    const record = toInflightRecord(payload.request, nowMs, map);
    if (!record)
      return false;
    const current = map.get(record.id);
    if (current && sameInflightRecord(current, record))
      return false;
    map.set(record.id, record);
    return true;
  }
  if (payload.operation === "remove" && typeof payload.id === "string") {
    return map.delete(payload.id);
  }
  return false;
}
function toInflightViews(map, nowMs) {
  return [...map.values()].sort((a, b) => a.startedAt - b.startedAt).map((record) => ({
    id: record.id,
    model: record.model,
    method: record.method,
    path: record.path,
    elapsedMs: Math.max(0, nowMs - record.startedAt),
    respBytes: record.respBytes
  }));
}
function parseUpstreamMetrics(text) {
  const result = {
    decodeTps: null,
    promptTps: null,
    processing: null,
    deferred: null
  };
  const linePattern = /^llamacpp:([a-z0-9_]+)(?:\{[^}]*\})?\s+(\S+)\s*$/;
  let sawLlamacppMetric = false;
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(linePattern);
    if (!match)
      continue;
    sawLlamacppMetric = true;
    const name = match[1];
    const value = Number(match[2]);
    if (!Number.isFinite(value) || value < 0)
      continue;
    if (name === "predicted_tokens_seconds")
      result.decodeTps = value;
    else if (name === "prompt_tokens_seconds")
      result.promptTps = value;
    else if (name === "requests_processing")
      result.processing = value;
    else if (name === "requests_deferred")
      result.deferred = value;
  }
  return sawLlamacppMetric ? result : null;
}
function combineMetrics(values) {
  const present = values.filter((value) => value !== null);
  if (present.length === 0)
    return null;
  const sum = (key) => {
    let total = 0;
    let any = false;
    for (const item of present) {
      const value = item[key];
      if (value !== null) {
        total += value;
        any = true;
      }
    }
    return any ? total : null;
  };
  return {
    decodeTps: sum("decodeTps"),
    promptTps: sum("promptTps"),
    processing: sum("processing"),
    deferred: sum("deferred")
  };
}
function reducePerformance(payload) {
  if (!isObject(payload) || !Array.isArray(payload.series))
    return null;
  const entries = payload.series.filter(isObject).map((raw) => ({
    device: asString(raw.device),
    metric: asString(raw.metric),
    v: Array.isArray(raw.v) ? raw.v : []
  })).filter((series) => series.metric !== "");
  const latest = (metric, device) => {
    const series = entries.find((entry) => entry.metric === metric && (device === undefined || entry.device === device));
    if (!series || series.v.length === 0)
      return null;
    const value = series.v[series.v.length - 1];
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  };
  const gpuDevice = entries.find((entry) => entry.metric === "gpu.util")?.device ?? entries.find((entry) => entry.metric.startsWith("gpu."))?.device ?? null;
  let gpuName = null;
  if (gpuDevice && Array.isArray(payload.devices)) {
    const device = payload.devices.find((candidate) => isObject(candidate) && asString(candidate.id) === gpuDevice);
    if (isObject(device) && typeof device.name === "string" && device.name !== "") {
      gpuName = device.name;
    }
  }
  const gpu = gpuDevice ? {
    name: gpuName,
    utilPercent: latest("gpu.util", gpuDevice),
    memUsedBytes: latest("gpu.mem.used", gpuDevice),
    memTotalBytes: latest("gpu.mem.total", gpuDevice),
    tempC: latest("gpu.temp", gpuDevice),
    fanPercent: latest("gpu.fan", gpuDevice)
  } : null;
  const waitingForModel = Array.isArray(payload.waitingForModel) ? payload.waitingForModel.filter((item) => typeof item === "string") : [];
  return { waitingForModel, hardware: { gpu } };
}
function parseModelPaths(cmd) {
  const paths = [];
  const pattern = /--model\s+(?:"([^"]+)"|(\S+))/g;
  let match;
  while ((match = pattern.exec(cmd)) !== null) {
    paths.push(match[1] ?? match[2]);
  }
  return paths;
}

// service/monitor.ts
function isObject2(value) {
  return typeof value === "object" && value !== null;
}
function asString2(value) {
  return typeof value === "string" ? value : "";
}
function trimBaseUrl(baseUrl) {
  return baseUrl.replace(/\/+$/, "");
}
function noneThroughput() {
  return { source: "none", decodeTps: null, promptTps: null, processing: null, deferred: null };
}
async function defaultStatFn(path) {
  try {
    const info = await stat(path);
    return info.size;
  } catch {
    return null;
  }
}
function parseRunningCmds(value) {
  if (!isObject2(value) || !Array.isArray(value.running))
    return [];
  return value.running.map((raw) => isObject2(raw) ? asString2(raw.cmd) : "").filter((cmd) => cmd !== "");
}
function emptySnapshot(now) {
  return {
    ok: false,
    error: "Waiting for llama-swap",
    polledAt: now,
    version: null,
    running: [],
    models: { loaded: 0, total: 0 },
    waitingForModel: [],
    inflight: [],
    throughput: noneThroughput(),
    totals: { input: 0, output: 0, cache: 0 },
    sparkline: [],
    hardware: null,
    recent: [],
    weightsBytes: null
  };
}
function settle(promise) {
  return promise.then((value) => ({ ok: true, value }), () => ({ ok: false }));
}
function parseRunning(value) {
  if (!isObject2(value) || !Array.isArray(value.running))
    return [];
  return value.running.map((raw) => {
    const item = isObject2(raw) ? raw : {};
    const ttl = typeof item.ttl === "number" && Number.isFinite(item.ttl) ? item.ttl : null;
    return {
      model: asString2(item.model),
      state: asString2(item.state),
      proxy: asString2(item.proxy),
      ttl
    };
  });
}
function countModels(value) {
  if (!isObject2(value) || !Array.isArray(value.data))
    return null;
  let loaded = 0;
  for (const raw of value.data) {
    if (!isObject2(raw) || !isObject2(raw.status))
      continue;
    if (raw.status.value === "loaded")
      loaded += 1;
  }
  return { loaded, total: value.data.length };
}
function parseSseEvent(frame) {
  const dataLines = frame.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart());
  if (dataLines.length === 0)
    return null;
  let outer;
  try {
    outer = JSON.parse(dataLines.join(`
`));
  } catch {
    return null;
  }
  if (!isObject2(outer) || typeof outer.type !== "string")
    return null;
  return { type: outer.type, data: typeof outer.data === "string" ? outer.data : "" };
}
function handleSseFrame(frame, inflightMap) {
  const event = parseSseEvent(frame);
  if (!event || event.type !== "inflight" || event.data === "")
    return false;
  let inner;
  try {
    inner = JSON.parse(event.data);
  } catch {
    return false;
  }
  return applyInflightEvent(inflightMap, inner, Date.now());
}
function sseFrameWakesMonitor(frame) {
  const event = parseSseEvent(frame);
  return event !== null && (event.type === "modelStatus" || event.type === "activity");
}
var LIVE_SAMPLE_LIMIT = 30;
function createMonitor(options) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = trimBaseUrl(options.baseUrl);
  const pollMs = options.pollMs ?? 2000;
  const hardwareMs = options.hardwareMs ?? 1e4;
  const statFn = options.statFn ?? defaultStatFn;
  const inflightMap = new Map;
  let latest = emptySnapshot(Date.now());
  let lastEmitted = "";
  let lastPublishedPolledAt = 0;
  let cachedHardware = null;
  let cachedWaitingForModel = [];
  let lastHardwareAt = null;
  let lastKnownRunning = 0;
  let pendingHardwareRetries = 0;
  let liveSparkline = [];
  let liveModelKey = "";
  let cachedWeightsBytes = null;
  let started = false;
  let stopped = false;
  let pollTimer = null;
  let refreshQueued = false;
  let eventController = null;
  let refreshController = null;
  let refreshInFlight = null;
  let refreshGeneration = 0;
  let sleepTimer = null;
  let sleepDone = null;
  function requestSignal(stopSignal) {
    if (typeof AbortSignal.timeout !== "function")
      return stopSignal;
    const timeout = AbortSignal.timeout(3000);
    if (typeof AbortSignal.any === "function")
      return AbortSignal.any([stopSignal, timeout]);
    return timeout;
  }
  async function fetchJson(url, stopSignal) {
    const init = { signal: requestSignal(stopSignal) };
    const response = await fetchImpl(url, init);
    if (!response.ok)
      throw new Error(`HTTP ${response.status}`);
    return await response.json();
  }
  async function fetchMetricsText(proxy, stopSignal) {
    const init = { signal: requestSignal(stopSignal) };
    const response = await fetchImpl(`${proxy.replace(/\/+$/, "")}/metrics`, init);
    if (!response.ok)
      return null;
    return await response.text();
  }
  function publish(snapshot) {
    if (stopped)
      return snapshot;
    const polledAt = Math.max(snapshot.polledAt, lastPublishedPolledAt);
    const next = polledAt === snapshot.polledAt ? snapshot : { ...snapshot, polledAt };
    lastPublishedPolledAt = polledAt;
    latest = next;
    const serialized = JSON.stringify(next);
    if (serialized === lastEmitted)
      return next;
    lastEmitted = serialized;
    if (!options.onUpdate)
      return next;
    try {
      options.onUpdate(next);
    } catch {}
    return next;
  }
  function publishInflightUpdate() {
    if (stopped || !latest.ok)
      return;
    const now = Date.now();
    publish({ ...latest, polledAt: now, inflight: toInflightViews(inflightMap, now) });
  }
  async function computeWeightsBytes(cmds) {
    const paths = cmds.flatMap((cmd) => parseModelPaths(cmd));
    if (paths.length === 0)
      return null;
    const sizes = await Promise.all(paths.map((path) => statFn(path)));
    const known = sizes.filter((size) => size !== null);
    return known.length === 0 ? null : known.reduce((sum, size) => sum + size, 0);
  }
  async function performRefresh(now, stopSignal, generation) {
    const [versionR, runningR, modelsR, activityR] = await Promise.all([
      settle(fetchJson(`${baseUrl}/api/version`, stopSignal)),
      settle(fetchJson(`${baseUrl}/running`, stopSignal)),
      settle(fetchJson(`${baseUrl}/v1/models`, stopSignal)),
      settle(fetchJson(`${baseUrl}/api/metrics/activity?limit=25`, stopSignal))
    ]);
    if (stopped || generation !== refreshGeneration)
      return latest;
    if (!runningR.ok) {
      inflightMap.clear();
      liveSparkline = [];
      liveModelKey = "";
      cachedWeightsBytes = null;
      const failed = {
        ok: false,
        error: "llama-swap is not reachable",
        polledAt: now,
        version: null,
        running: [],
        models: { loaded: 0, total: 0 },
        waitingForModel: [],
        inflight: toInflightViews(inflightMap, now),
        throughput: noneThroughput(),
        totals: { input: 0, output: 0, cache: 0 },
        sparkline: [],
        hardware: cachedHardware,
        recent: [],
        weightsBytes: null
      };
      if (!stopped && generation === refreshGeneration)
        return publish(failed);
      return failed;
    }
    const running = parseRunning(runningR.value);
    lastKnownRunning = running.length;
    const modelKey = running.map((item) => item.model).sort().join("|");
    const modelSetChanged = modelKey !== liveModelKey;
    if (modelSetChanged) {
      liveModelKey = modelKey;
      liveSparkline = [];
      cachedWeightsBytes = await computeWeightsBytes(parseRunningCmds(runningR.value));
    }
    const shouldFetchHardware = lastHardwareAt === null || now - lastHardwareAt >= hardwareMs || modelSetChanged || pendingHardwareRetries > 0;
    if (shouldFetchHardware) {
      const perfR = await settle(fetchJson(`${baseUrl}/api/performance`, stopSignal));
      if (stopped || generation !== refreshGeneration)
        return latest;
      if (perfR.ok) {
        lastHardwareAt = now;
        const summary = reducePerformance(perfR.value);
        if (summary) {
          cachedHardware = summary.hardware;
          cachedWaitingForModel = summary.waitingForModel;
        }
        pendingHardwareRetries = 0;
      } else if (modelSetChanged) {
        pendingHardwareRetries = 2;
      } else if (pendingHardwareRetries > 0) {
        pendingHardwareRetries -= 1;
      }
    }
    const modelCount = modelsR.ok ? countModels(modelsR.value) : null;
    const models = modelCount ?? { loaded: running.length, total: null };
    const activity = summarizeActivity(activityR.ok ? activityR.value : undefined);
    const version = versionR.ok && isObject2(versionR.value) && typeof versionR.value.version === "string" ? versionR.value.version : null;
    const metricResults = await Promise.all(running.filter((item) => /^https?:\/\//i.test(item.proxy)).map(async (item) => {
      try {
        const text = await fetchMetricsText(item.proxy, stopSignal);
        return text === null ? null : parseUpstreamMetrics(text);
      } catch {
        return null;
      }
    }));
    const combined = combineMetrics(metricResults);
    if (stopped || generation !== refreshGeneration)
      return latest;
    let throughput;
    if (combined && (combined.decodeTps !== null || combined.promptTps !== null)) {
      throughput = {
        source: "metrics",
        decodeTps: combined.decodeTps,
        promptTps: combined.promptTps,
        processing: combined.processing,
        deferred: combined.deferred
      };
    } else if (activity.fallback.decodeTps !== null || activity.fallback.promptTps !== null) {
      throughput = {
        source: "activity",
        decodeTps: activity.fallback.decodeTps,
        promptTps: activity.fallback.promptTps,
        processing: null,
        deferred: null
      };
    } else {
      throughput = noneThroughput();
    }
    if (throughput.source === "metrics" && running.length > 0) {
      liveSparkline.push(throughput.decodeTps ?? 0);
      if (liveSparkline.length > LIVE_SAMPLE_LIMIT)
        liveSparkline.shift();
    }
    const sparkline = running.length === 0 ? [] : throughput.source === "metrics" ? [...liveSparkline] : activity.sparkline;
    const snapshot = {
      ok: true,
      error: null,
      polledAt: now,
      version,
      running,
      models,
      waitingForModel: cachedWaitingForModel,
      inflight: toInflightViews(inflightMap, now),
      throughput,
      totals: activity.totals,
      sparkline,
      hardware: cachedHardware,
      recent: activity.recent,
      weightsBytes: cachedWeightsBytes
    };
    if (!stopped && generation === refreshGeneration)
      return publish(snapshot);
    return snapshot;
  }
  function refresh(now = Date.now()) {
    if (refreshInFlight)
      return refreshInFlight;
    const controller = new AbortController;
    const generation = ++refreshGeneration;
    refreshController = controller;
    let tracked;
    tracked = performRefresh(now, controller.signal, generation).finally(() => {
      if (refreshController === controller)
        refreshController = null;
      if (refreshInFlight === tracked)
        refreshInFlight = null;
    });
    refreshInFlight = tracked;
    return tracked;
  }
  function cancelWait() {
    if (sleepTimer) {
      clearTimeout(sleepTimer);
      sleepTimer = null;
    }
    if (sleepDone) {
      const done = sleepDone;
      sleepDone = null;
      done();
    }
  }
  function wait(ms) {
    return new Promise((resolve) => {
      sleepDone = resolve;
      sleepTimer = setTimeout(() => {
        sleepTimer = null;
        sleepDone = null;
        resolve();
      }, ms);
    });
  }
  async function runEventStream() {
    while (!stopped) {
      const controller = new AbortController;
      eventController = controller;
      try {
        const response = await fetchImpl(`${baseUrl}/api/events`, {
          headers: { Accept: "text/event-stream" },
          signal: controller.signal
        });
        if (!response.ok || !response.body)
          throw new Error(`SSE HTTP ${response.status}`);
        const reader = response.body.getReader();
        const decoder = new TextDecoder;
        let buffer = "";
        while (!stopped) {
          const { value, done } = await reader.read();
          if (done)
            break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? "";
          let applied = false;
          let wake = false;
          for (const frame of frames) {
            if (handleSseFrame(frame, inflightMap))
              applied = true;
            if (sseFrameWakesMonitor(frame))
              wake = true;
          }
          if (applied)
            publishInflightUpdate();
          if (wake)
            requestRefresh();
        }
      } catch {}
      if (eventController === controller)
        eventController = null;
      if (stopped)
        break;
      await wait(2000);
    }
  }
  function afterRefresh(snapshot, generation) {
    if (stopped || generation !== refreshGeneration)
      return;
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    const continuePolling = snapshot.ok ? snapshot.running.length > 0 || pendingHardwareRetries > 0 : lastKnownRunning > 0 || pendingHardwareRetries > 0;
    if (continuePolling) {
      pollTimer = setTimeout(() => {
        pollTimer = null;
        requestRefresh();
      }, pollMs);
    }
  }
  function drainQueuedRefresh() {
    if (stopped || !refreshQueued)
      return;
    refreshQueued = false;
    requestRefresh();
  }
  function requestRefresh() {
    if (stopped)
      return;
    if (refreshInFlight) {
      refreshQueued = true;
      refreshInFlight.then(drainQueuedRefresh, drainQueuedRefresh);
      return;
    }
    const pending = refresh();
    const generation = refreshGeneration;
    pending.then((snapshot) => afterRefresh(snapshot, generation), () => {});
  }
  return {
    start() {
      if (started)
        return;
      started = true;
      stopped = false;
      refreshQueued = false;
      requestRefresh();
      runEventStream();
    },
    stop() {
      stopped = true;
      started = false;
      refreshQueued = false;
      liveSparkline = [];
      liveModelKey = "";
      cachedWeightsBytes = null;
      lastKnownRunning = 0;
      pendingHardwareRetries = 0;
      refreshGeneration += 1;
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      refreshController?.abort();
      refreshController = null;
      refreshInFlight = null;
      cancelWait();
      eventController?.abort();
      eventController = null;
    },
    refresh,
    getSnapshot() {
      return latest;
    }
  };
}

// service/server.ts
import http from "node:http";

// shared/format.ts
function formatBytesPair(used, total) {
  if (used === null || total === null || !Number.isFinite(used) || !Number.isFinite(total) || used < 0 || total <= 0) {
    return "-";
  }
  const max = Math.max(used, total);
  if (max < 1024)
    return `${Math.round(used)} / ${Math.round(total)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let usedScaled = used;
  let totalScaled = total;
  let unit = units[units.length - 1];
  for (let index = 0;index < units.length; index += 1) {
    usedScaled /= 1024;
    totalScaled /= 1024;
    unit = units[index];
    if (Math.max(usedScaled, totalScaled) < 1024 || index === units.length - 1)
      break;
  }
  return `${usedScaled.toFixed(1)} / ${totalScaled.toFixed(1)} ${unit}`;
}
function formatBytes(value) {
  if (value === null || !Number.isFinite(value) || value < 0)
    return "-";
  if (value < 1024)
    return `${Math.round(value)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let scaled = value;
  let unit = units[units.length - 1];
  for (let index = 0;index < units.length; index += 1) {
    scaled /= 1024;
    unit = units[index];
    if (scaled < 1024 || index === units.length - 1)
      break;
  }
  return `${scaled.toFixed(1)} ${unit}`;
}

// service/status.ts
function capitalize(value) {
  return value ? `${value[0].toUpperCase()}${value.slice(1)}` : value;
}
function clip(value, max) {
  return value.length <= max ? value : `${value.slice(0, Math.max(0, max - 1))}…`;
}
function modelStateText(running) {
  const states = [...new Set(running.map((item) => item.state).filter(Boolean))];
  return states.length > 0 ? states.map(capitalize).join(", ") : "Running";
}
function modelValue(running) {
  const names = running.map((item) => item.model || "model");
  if (names.length === 0)
    return "";
  if (names.length === 1)
    return clip(names[0], 80);
  const suffix = ` +${names.length - 1} more`;
  const room = 80 - suffix.length;
  const first = room > 0 ? clip(names[0], room) : "";
  return clip(`${first}${suffix}`, 80);
}
function modelCountText(models) {
  const total = models.total === null ? "?" : String(models.total);
  return `${models.loaded}/${total}`;
}
function rateValue(value) {
  if (value === null || !Number.isFinite(value))
    return "-";
  return `${value.toFixed(1)} tok/s`;
}
function gpuRow(snapshot) {
  if (!snapshot.ok) {
    return {
      kind: "line",
      id: "gpu",
      label: "GPU",
      dot: "muted",
      value: "Unavailable",
      valueTone: "muted"
    };
  }
  if (snapshot.waitingForModel.length > 0) {
    return {
      kind: "line",
      id: "gpu",
      label: "GPU",
      dot: "warning",
      content: { kind: "text", text: "Paused until loaded", tone: "warning" },
      tooltip: "GPU monitor paused until a model loads",
      value: "-",
      valueTone: "muted"
    };
  }
  const gpu = snapshot.hardware?.gpu ?? null;
  if (!gpu) {
    return {
      kind: "line",
      id: "gpu",
      label: "GPU",
      dot: "muted",
      value: "Unavailable",
      valueTone: "muted"
    };
  }
  const util = gpu.utilPercent !== null ? `${gpu.utilPercent.toFixed(1)}%` : null;
  const vram = formatBytesPair(gpu.memUsedBytes, gpu.memTotalBytes);
  const base = util && vram !== "-" ? `${util} · ${vram}` : util ?? (vram !== "-" ? vram : "-");
  const weights = snapshot.weightsBytes !== null ? formatBytes(snapshot.weightsBytes) : null;
  const value = weights === null ? base : base === "-" ? weights : `${base} · ${weights}`;
  const vramPercent = gpu.memUsedBytes !== null && gpu.memTotalBytes !== null && gpu.memTotalBytes > 0 ? Math.max(0, Math.min(100, gpu.memUsedBytes / gpu.memTotalBytes * 100)) : null;
  const row = {
    kind: "line",
    id: "gpu",
    label: "GPU",
    value
  };
  if (vramPercent !== null) {
    row.content = { kind: "bar", value: Math.round(vramPercent), tone: "accent" };
  }
  if (util === null && vram === "-")
    row.valueTone = "muted";
  return row;
}
function buildStatusView(snapshot) {
  const rows = [];
  if (!snapshot.ok) {
    rows.push({
      kind: "line",
      id: "model",
      label: "Model",
      dot: "error",
      value: "Unreachable",
      valueTone: "error"
    });
  } else if (snapshot.running.length > 0) {
    rows.push({
      kind: "line",
      id: "model",
      label: "Model",
      dot: "success",
      content: {
        kind: "text",
        text: clip(`${modelStateText(snapshot.running)} · ${modelCountText(snapshot.models)}`, 200)
      },
      value: modelValue(snapshot.running)
    });
  } else {
    rows.push({
      kind: "line",
      id: "model",
      label: "Model",
      dot: "muted",
      content: {
        kind: "text",
        text: clip(`Idle · ${modelCountText(snapshot.models)}`, 200)
      },
      value: "No model loaded",
      valueTone: "muted"
    });
  }
  const chartValues = snapshot.sparkline.slice(-120);
  const hasSamples = snapshot.ok && chartValues.length > 0;
  const throughputRow = {
    kind: "line",
    id: "throughput",
    label: "Throughput",
    value: hasSamples ? rateValue(snapshot.throughput.decodeTps) : "-"
  };
  if (hasSamples) {
    throughputRow.content = {
      kind: "chart",
      values: chartValues,
      max: Math.max(1, ...chartValues),
      ...snapshot.throughput.source === "metrics" ? { step: 2 } : {},
      tone: "accent"
    };
  }
  if (throughputRow.value === "-")
    throughputRow.valueTone = "muted";
  rows.push(throughputRow);
  rows.push(gpuRow(snapshot));
  const chips = [];
  if (snapshot.inflight.length > 0) {
    chips.push({ id: "inflight", label: `${snapshot.inflight.length} in flight`, tone: "info" });
  }
  if (snapshot.throughput.processing !== null && snapshot.throughput.processing > 0) {
    chips.push({
      id: "processing",
      label: `${snapshot.throughput.processing} processing`,
      tone: "accent"
    });
  }
  if (snapshot.throughput.deferred !== null && snapshot.throughput.deferred > 0) {
    chips.push({
      id: "deferred",
      label: `${snapshot.throughput.deferred} deferred`,
      tone: "warning"
    });
  }
  if (chips.length > 0) {
    rows.push({
      kind: "line",
      id: "requests",
      label: "Requests",
      content: { kind: "chips", chips }
    });
  }
  return { rows };
}

// service/server.ts
function requestPathname(url) {
  try {
    return new URL(url ?? "/", "http://127.0.0.1").pathname;
  } catch {
    return null;
  }
}
function createRequestHandler(monitor, token) {
  return (req, res) => {
    const sendJson = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${token}`) {
      sendJson(401, {});
      return;
    }
    const pathname = requestPathname(req.url);
    if (pathname === null) {
      sendJson(404, { error: "not found" });
      return;
    }
    if (req.method === "GET" && pathname === "/health") {
      sendJson(200, { status: "ok" });
      return;
    }
    if (req.method === "GET" && pathname === "/snapshot") {
      sendJson(200, monitor.getSnapshot());
      return;
    }
    if (req.method === "GET" && pathname === "/status") {
      sendJson(200, buildStatusView(monitor.getSnapshot()));
      return;
    }
    sendJson(404, { error: "not found" });
  };
}
function createServer(monitor, token) {
  return http.createServer(createRequestHandler(monitor, token));
}

// service/main.ts
function main() {
  const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
  const token = process.env.OPENCHAMBER_SERVICE_TOKEN;
  if (!Number.isInteger(port) || port <= 0 || !token) {
    process.stderr.write(`Missing OPENCHAMBER_SERVICE_PORT or OPENCHAMBER_SERVICE_TOKEN
`);
    process.exit(1);
  }
  const host = createServiceHost({ env: process.env });
  const monitor = createMonitor({
    baseUrl: "http://127.0.0.1:8080",
    onUpdate: (snapshot) => {
      host.emit("snapshot", snapshot).catch(() => {});
    }
  });
  const server = createServer(monitor, token);
  const shutdown = () => {
    monitor.stop();
    server.close(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  server.listen(port, "127.0.0.1", () => {
    monitor.start();
  });
}
main();
