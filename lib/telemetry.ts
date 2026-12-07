/**
 * Shared plumbing for the telemetry extensions: env switches, a quiet HTTP POST,
 * and process-wide drop counters (so the metrics extension can report what the
 * logs extension dropped, even if each extension loads its own copy of this module).
 */

type Env = Record<string, string | undefined>;

/** FACTORY_TELEMETRY=0 (or false/off/no) disables every telemetry extension. */
export function telemetryEnabled(env: Env = process.env): boolean {
  const v = env.FACTORY_TELEMETRY?.trim().toLowerCase();
  return !(v === "0" || v === "false" || v === "off" || v === "no");
}

/** FACTORY_TELEMETRY_CONTENT=1 opts in to prompts, tool arguments and output text. */
export function contentEnabled(env: Env = process.env): boolean {
  const v = env.FACTORY_TELEMETRY_CONTENT?.trim().toLowerCase();
  return v === "1" || v === "true" || v === "on" || v === "yes";
}

export function baseUrl(value: string | undefined, fallback: string): string {
  return (value?.trim() || fallback).replace(/\/+$/, "");
}

export function truncate(text: string | undefined, max: number): string | undefined {
  if (text === undefined) return undefined;
  return text.length > max ? `${text.slice(0, max)}…[+${text.length - max}]` : text;
}

/**
 * POST and report success. Never throws, never rejects. Times out after `timeoutMs`.
 * Any non-2xx status counts as failure.
 */
export async function postQuietly(url: string, body: string, contentType: string, timeoutMs = 2000): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": contentType },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    // Drain so the socket is released.
    await res.arrayBuffer().catch(() => undefined);
    return res.ok;
  } catch {
    return false;
  }
}

export const TELEMETRY_CHANNEL = "factory:telemetry";

export type FieldValue = string | number | boolean;

/** One fact a producer observed: one log record and, optionally, one counter increment. */
export interface TelemetryFact {
  /** snake_case, /^[a-z][a-z0-9_]*$/. */
  event: string;
  /** Short `_msg`, never content. */
  msg: string;
  fields: Record<string, FieldValue>;
  /** `name` must match /^factory_[a-z0-9_]+_total$/. */
  counter?: { name: string; labels: Record<string, string> };
}

/** The subset of pi's EventBus that facts travel on. */
export interface Bus {
  emit(channel: string, data: unknown): void;
  on(channel: string, handler: (data: unknown) => void): () => void;
}

export function publishTelemetry(bus: Bus, fact: TelemetryFact): void {
  bus.emit(TELEMETRY_CHANNEL, fact);
}

/** Keys a fact must not set: identity labels (sinks own them) and the record's own columns. */
const RESERVED_KEYS = new Set([
  "factory_id",
  "agent_id",
  "parent_agent_id",
  "herdr_terminal",
  "herdr_session",
  "session_id",
  "cwd",
  "branch",
  "model",
  "_time",
  "_msg",
  "event",
  "turn_index",
  "le",
]);
const EVENT_RE = /^[a-z][a-z0-9_]*$/;
const COUNTER_RE = /^factory_[a-z0-9_]+_total$/;
const LABEL_KEY_RE = /^[a-z][a-z0-9_]*$/;
const LABEL_VALUE_MAX = 128;

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/**
 * Boundary parse: any extension can emit on the bus. Returns undefined for a malformed fact.
 * Reserved keys and non-primitive field values are dropped; a malformed counter is dropped
 * and the log record is kept.
 */
export function parseFact(data: unknown): TelemetryFact | undefined {
  if (!isRecord(data)) return undefined;
  const { event, msg, fields: rawFields, counter: rawCounter } = data;
  if (typeof event !== "string" || !EVENT_RE.test(event) || RESERVED_KEYS.has(event)) return undefined;
  if (typeof msg !== "string" || !msg) return undefined;
  if (!isRecord(rawFields)) return undefined;

  const fields: Record<string, FieldValue> = {};
  for (const [k, v] of Object.entries(rawFields)) {
    if (RESERVED_KEYS.has(k)) continue;
    if (typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) fields[k] = v;
  }

  const fact: TelemetryFact = { event, msg, fields };
  if (isRecord(rawCounter) && typeof rawCounter.name === "string" && COUNTER_RE.test(rawCounter.name) && isRecord(rawCounter.labels)) {
    const labels: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawCounter.labels)) {
      if (RESERVED_KEYS.has(k) || !LABEL_KEY_RE.test(k)) continue;
      if (typeof v === "string" && v.length <= LABEL_VALUE_MAX) labels[k] = v;
    }
    fact.counter = { name: rawCounter.name, labels };
  }
  return fact;
}

/** Subscribe a sink to facts. Malformed facts are skipped and a throwing sink never reaches the bus. */
export function subscribeTelemetry(bus: Bus, sink: (fact: TelemetryFact) => void): () => void {
  return bus.on(TELEMETRY_CHANNEL, (data) => {
    try {
      const fact = parseFact(data);
      if (fact) sink(fact);
    } catch {
      // Telemetry must never break the agent.
    }
  });
}

export type Signal = "logs" | "metrics";

function dropTable(): Record<Signal, number> {
  const g = globalThis as Record<symbol, unknown>;
  const key = Symbol.for("factory.telemetry.dropped");
  let t = g[key] as Record<Signal, number> | undefined;
  if (!t) {
    t = { logs: 0, metrics: 0 };
    g[key] = t;
  }
  return t;
}

export function recordDropped(signal: Signal, n = 1): void {
  if (n > 0) dropTable()[signal] += n;
}

export function droppedCounts(): Readonly<Record<Signal, number>> {
  return { ...dropTable() };
}

/** Test helper. */
export function resetDropped(): void {
  const t = dropTable();
  t.logs = 0;
  t.metrics = 0;
}
