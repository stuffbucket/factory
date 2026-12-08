/**
 * telemetry-logs: stream pi lifecycle events as structured JSON lines to VictoriaLogs.
 *
 * One record per interesting event (session, agent run, turn, assistant message, tool
 * execution, provider HTTP status, compaction, model change). `_msg` starts with an owner tag and
 * `level` is derived from the event (record.ts). Records are queued, sent in
 * batches to /insert/jsonline, and dropped (and counted) when VictoriaLogs is unreachable.
 * Prompts, tool arguments and outputs are only included with FACTORY_TELEMETRY_CONTENT=1.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getProcessIdentity, identity, modelLabel, type IdentityContext, type ProcessIdentity } from "../../lib/identity.ts";
import {
  baseUrl,
  contentEnabled,
  postQuietly,
  recordDropped,
  subscribeContext,
  subscribeTelemetry,
  telemetryEnabled,
  truncate,
  type Level,
} from "../../lib/telemetry.ts";
import { levelOf, ownerTag } from "./record.ts";

export interface TelemetryLogsOptions {
  /** VictoriaLogs base URL. Default: FACTORY_VLOGS_URL or http://127.0.0.1:9428. */
  url?: string;
  flushIntervalMs?: number;
  /** Flush as soon as this many records are queued. */
  batchSize?: number;
  /** Records beyond this are dropped and counted. */
  maxQueue?: number;
  /** Per-request timeout. */
  timeoutMs?: number;
  /** After a failed send, skip sending (records keep queueing, up to maxQueue) for this long. */
  backoffMs?: number;
  /** Include prompts, tool args and output text. Default: FACTORY_TELEMETRY_CONTENT. */
  content?: boolean;
  identity?: ProcessIdentity;
}

const ERROR_MAX = 500;
const CONTENT_MAX = 4000;
const MAX_PER_REQUEST = 1000;

/** Fields that identify a log stream in VictoriaLogs: one stream per agent process. */
export const STREAM_FIELDS = ["factory_id", "agent_id"];

export function insertUrl(base: string): string {
  const q = new URLSearchParams({
    _stream_fields: STREAM_FIELDS.join(","),
    _msg_field: "_msg",
    _time_field: "_time",
  });
  return `${base}/insert/jsonline?${q}`;
}

/** Bounded, batched, fire-and-forget sender. Never throws. */
export class LogShipper {
  private queue: string[] = [];
  private inflight: Promise<void> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private backoffUntil = 0;
  dropped = 0;
  sent = 0;

  private readonly url: string;
  private readonly opts: Required<Pick<TelemetryLogsOptions, "flushIntervalMs" | "batchSize" | "maxQueue" | "timeoutMs" | "backoffMs">>;

  constructor(url: string, opts: LogShipper["opts"]) {
    this.url = url;
    this.opts = opts;
  }

  get queued(): number {
    return this.queue.length;
  }

  push(record: Record<string, unknown>): void {
    if (this.queue.length >= this.opts.maxQueue) {
      this.drop(1);
      return;
    }
    let line: string;
    try {
      line = JSON.stringify(record);
    } catch {
      this.drop(1);
      return;
    }
    this.queue.push(line);
    this.ensureTimer();
    if (this.queue.length >= this.opts.batchSize) void this.flush();
  }

  private drop(n: number): void {
    this.dropped += n;
    recordDropped("logs", n);
  }

  private ensureTimer(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.flush(), this.opts.flushIntervalMs);
    this.timer.unref?.();
  }

  /** Send what is queued (one request at a time). Resolves when that request settles. */
  flush(): Promise<void> {
    if (this.inflight) return this.inflight;
    if (this.queue.length === 0 || Date.now() < this.backoffUntil) return Promise.resolve();
    const batch = this.queue.splice(0, MAX_PER_REQUEST);
    this.inflight = postQuietly(this.url, `${batch.join("\n")}\n`, "application/stream+json", this.opts.timeoutMs)
      .then((ok) => {
        if (ok) {
          this.sent += batch.length;
        } else {
          this.drop(batch.length);
          this.backoffUntil = Date.now() + this.opts.backoffMs;
        }
      })
      .finally(() => {
        this.inflight = undefined;
      });
    return this.inflight;
  }

  /** Flush everything (bounded by `timeoutMs`), then stop the timer. Remaining records are dropped. */
  async close(timeoutMs = 1500): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    const deadline = Date.now() + timeoutMs;
    const work = (async () => {
      if (this.inflight) await this.inflight;
      while (this.queue.length > 0 && Date.now() >= this.backoffUntil && Date.now() < deadline) {
        await this.flush();
      }
    })();
    let t: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([work, new Promise<void>((r) => (t = setTimeout(r, timeoutMs)))]);
    if (t) clearTimeout(t);
    if (this.queue.length > 0) {
      this.drop(this.queue.length);
      this.queue = [];
    }
  }
}

function textOf(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const parts = content
    .filter((c): c is { type: string; text: string } => !!c && typeof c === "object" && (c as any).type === "text" && typeof (c as any).text === "string")
    .map((c) => c.text);
  return parts.length ? parts.join("\n") : undefined;
}

function safeJson(value: unknown): string | undefined {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

type Fields = Record<string, unknown>;

/** One telemetry-logs record: `_time`, `_msg` (`<owner> │ <msg>`), `event`, `level`, identity labels and event fields. */
export type LogRecord = Fields & { _time: string; _msg: string; event: string; level: Level };

export interface ObserveOptions {
  /** Include prompts, tool args and output text. */
  content: boolean;
  identity: ProcessIdentity;
  /** Records the sink has dropped so far, reported on session_shutdown. */
  dropped?: () => number;
}

/**
 * Turn pi lifecycle events and `factory:telemetry` facts into records and hand each to `sink`.
 * Handlers never throw into pi and never return a value, so they never transform events.
 */
export function observeAgentEvents(pi: ExtensionAPI, sink: (record: LogRecord) => void, options: ObserveOptions): void {
  const { content, identity: base } = options;
  let lastCtx: IdentityContext | undefined;
  let issues: number[] = [];
  let turnIndex: number | undefined;
  let turnStartedAt: number | undefined;
  let runStartedAt: number | undefined;
  const toolStarts = new Map<string, number>();

  const emit = (ctx: IdentityContext | undefined, event: string, msg: string, fields: Fields = {}, level?: Level) => {
    const id = identity(ctx, base);
    const record: LogRecord = {
      _time: new Date().toISOString(),
      _msg: `${ownerTag(id.factory_id, id.cwd, issues)} │ ${msg}`,
      event,
      level: level ?? levelOf(event, fields),
      ...id,
    };
    if (issues.length > 0) record.issue = issues.join(",");
    if (turnIndex !== undefined && !("turn_index" in fields)) record.turn_index = turnIndex;
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) record[k] = v;
    sink(record);
  };

  const on = (name: string, fn: (event: any, ctx: any) => void) =>
    guardedOn(pi, name, (event, ctx) => {
      if (ctx) lastCtx = ctx;
      fn(event, ctx);
    });

  subscribeTelemetry(pi.events, (f) => emit(lastCtx, f.event, f.msg, f.fields, f.level));
  subscribeContext(pi.events, (c) => {
    issues = c.issues;
  });

  on("session_start", (e, ctx) => emit(ctx, "session_start", `session_start ${e.reason}`, { reason: e.reason }));

  on("session_shutdown", (e, ctx) =>
    emit(ctx, "session_shutdown", `session_shutdown ${e.reason}`, { reason: e.reason, telemetry_dropped: options.dropped?.() }),
  );

  on("model_select", (e, ctx) =>
    emit(ctx, "model_select", `model_select ${modelLabel(e.model)}`, {
      model: modelLabel(e.model),
      previous_model: modelLabel(e.previousModel),
      source: e.source,
    }),
  );

  on("before_agent_start", (e, ctx) => {
    const prompt: string | undefined = e.messageType === "user" ? e.prompt : undefined;
    emit(ctx, "before_agent_start", "before_agent_start", {
      message_type: e.messageType,
      prompt_chars: prompt?.length,
      prompt: content ? truncate(prompt, CONTENT_MAX) : undefined,
    });
  });

  on("agent_start", (_e, ctx) => {
    runStartedAt ??= Date.now();
    emit(ctx, "agent_start", "agent_start");
  });

  on("agent_end", (e, ctx) => emit(ctx, "agent_end", "agent_end", { messages: Array.isArray(e.messages) ? e.messages.length : undefined }));

  on("agent_settled", (e, ctx) => {
    const duration_ms = runStartedAt !== undefined ? Date.now() - runStartedAt : undefined;
    runStartedAt = undefined;
    emit(ctx, "agent_settled", `agent_settled${e.aborted ? " aborted" : ""} ${duration_ms ?? "?"}ms`, { aborted: !!e.aborted, duration_ms });
    turnIndex = undefined;
  });

  on("turn_start", (e, ctx) => {
    turnIndex = e.turnIndex;
    turnStartedAt = Date.now();
    emit(ctx, "turn_start", `turn_start ${e.turnIndex}`, { turn_index: e.turnIndex });
  });

  on("turn_end", (e, ctx) => {
    const m = e.message;
    emit(ctx, "turn_end", `turn_end ${e.turnIndex} ${e.outcome ?? ""}`.trim(), {
      turn_index: e.turnIndex,
      outcome: e.outcome,
      stop_reason: m?.role === "assistant" ? m.stopReason : undefined,
      tool_results: Array.isArray(e.toolResults) ? e.toolResults.length : undefined,
      duration_ms: turnStartedAt !== undefined ? Date.now() - turnStartedAt : undefined,
    });
  });

  on("message_end", (e, ctx) => {
    const m = e.message;
    if (!m || m.role !== "assistant") return;
    const u = m.usage ?? {};
    const model = m.provider ? `${m.provider}/${m.model}` : m.model;
    const latency = typeof m.timestamp === "number" ? Date.now() - m.timestamp : undefined;
    emit(ctx, "llm_response", `llm_response ${model} ${m.stopReason}${m.errorMessage ? ` ${truncate(m.errorMessage, 120)}` : ""}`, {
      model,
      response_model: m.responseModel,
      stop_reason: m.stopReason,
      input_tokens: u.input,
      output_tokens: u.output,
      cache_read_tokens: u.cacheRead,
      cache_write_tokens: u.cacheWrite,
      reasoning_tokens: u.reasoning,
      total_tokens: u.totalTokens,
      cost_usd: u.cost?.total,
      latency_ms: latency,
      error: truncate(m.errorMessage, ERROR_MAX),
      text: content ? truncate(textOf(m.content), CONTENT_MAX) : undefined,
    });
  });

  on("after_provider_response", (e, ctx) => {
    emit(ctx, "provider_response", `provider_response ${e.status}`, { status: e.status, ok: e.status < 400 });
  });

  on("tool_execution_start", (e, ctx) => {
    toolStarts.set(e.toolCallId, Date.now());
    emit(ctx, "tool_start", `tool_start ${e.toolName}`, {
      tool: e.toolName,
      tool_call_id: e.toolCallId,
      parent_tool_call_id: e.parentToolCallId,
      args: content ? truncate(safeJson(e.args), CONTENT_MAX) : undefined,
    });
  });

  on("tool_execution_end", (e, ctx) => {
    const started = toolStarts.get(e.toolCallId);
    toolStarts.delete(e.toolCallId);
    const duration_ms = typeof e.durationMs === "number" ? e.durationMs : started !== undefined ? Date.now() - started : undefined;
    const ok = !e.isError;
    const output = textOf(e.result?.content);
    emit(ctx, "tool_end", `tool_end ${e.toolName} ${ok ? "ok" : "error"} ${duration_ms ?? "?"}ms`, {
      tool: e.toolName,
      tool_call_id: e.toolCallId,
      parent_tool_call_id: e.parentToolCallId,
      ok,
      outcome: ok ? "ok" : "error",
      duration_ms,
      executed: typeof e.durationMs === "number",
      error: ok ? undefined : truncate(output, ERROR_MAX),
      output: content && ok ? truncate(output, CONTENT_MAX) : undefined,
    });
  });

  on("session_compact", (e, ctx) =>
    emit(ctx, "compaction", `compaction ${e.reason}`, { reason: e.reason, ok: true, will_retry: e.willRetry }),
  );
  on("session_compact_failed", (e, ctx) =>
    emit(ctx, "compaction", `compaction_failed ${e.reason}`, {
      reason: e.reason,
      ok: false,
      aborted: e.aborted,
      error: truncate(e.errorMessage, ERROR_MAX),
    }),
  );
}

/** Register a handler that can never throw into pi and never returns a value. */
function guardedOn(pi: ExtensionAPI, name: string, fn: (event: any, ctx: any) => void | Promise<void>): void {
  (pi.on as (n: string, h: (e: any, c: any) => Promise<void>) => void)(name, async (event, ctx) => {
    try {
      await fn(event, ctx);
    } catch {
      // Telemetry must never break the agent.
    }
  });
}

export function createTelemetryLogs(options: TelemetryLogsOptions = {}) {
  return function telemetryLogs(pi: ExtensionAPI): void {
    const url = insertUrl(baseUrl(options.url ?? process.env.FACTORY_VLOGS_URL, "http://127.0.0.1:9428"));
    const shipper = new LogShipper(url, {
      flushIntervalMs: options.flushIntervalMs ?? 1000,
      batchSize: options.batchSize ?? 100,
      maxQueue: options.maxQueue ?? 10_000,
      timeoutMs: options.timeoutMs ?? 2000,
      backoffMs: options.backoffMs ?? 5000,
    });
    observeAgentEvents(pi, (r) => shipper.push(r), {
      content: options.content ?? contentEnabled(),
      identity: options.identity ?? getProcessIdentity(),
      dropped: () => shipper.dropped,
    });
    // Registered after the observer, so the run's last records are queued before these send them.
    // Print/JSON modes can exit right after settling; ship what we have now.
    guardedOn(pi, "agent_settled", () => shipper.flush());
    guardedOn(pi, "session_shutdown", () => shipper.close());
  };
}

export default function telemetryLogs(pi: ExtensionAPI): void {
  if (!telemetryEnabled()) return;
  createTelemetryLogs()(pi);
}
