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
