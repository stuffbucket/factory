/**
 * telemetry-metrics: push harness performance metrics to VictoriaMetrics.
 *
 * Counters and histograms accumulate in-process and are pushed as Prometheus text to
 * /api/v1/import/prometheus every FACTORY_METRICS_INTERVAL_MS (default 10s) and on
 * session shutdown. Every series carries the process identity labels (factory_id,
 * agent_id, parent_agent_id, herdr_terminal, herdr_session); run, issue (the leases held, from
 * telemetry-swarm), session_id, cwd, branch and model live on the factory_agent_info series
 * only, to keep counter cardinality flat.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getProcessIdentity, sessionIdentity, type IdentityContext, type ProcessIdentity } from "../../lib/identity.ts";
import { baseUrl, droppedCounts, postQuietly, recordDropped, subscribeContext, subscribeTelemetry, telemetryEnabled } from "../../lib/telemetry.ts";
import { Registry, type Labels, type Rendered } from "./registry.ts";

export interface TelemetryMetricsOptions {
  /** VictoriaMetrics base URL. Default: FACTORY_VM_URL or http://127.0.0.1:8428. */
  url?: string;
  /** Push interval. Default: FACTORY_METRICS_INTERVAL_MS or 10000. */
  intervalMs?: number;
  timeoutMs?: number;
  identity?: ProcessIdentity;
}

export function importUrl(base: string): string {
  return `${base}/api/v1/import/prometheus`;
}

export function createTelemetryMetrics(options: TelemetryMetricsOptions = {}) {
  return function telemetryMetrics(pi: ExtensionAPI): void {
    const url = importUrl(baseUrl(options.url ?? process.env.FACTORY_VM_URL, "http://127.0.0.1:8428"));
    const intervalMs = options.intervalMs ?? (Number(process.env.FACTORY_METRICS_INTERVAL_MS) || 10_000);
    const timeoutMs = options.timeoutMs ?? 2000;
    const base = options.identity ?? getProcessIdentity();
    const { run, ...common } = base;
    const reg = new Registry();

    let timer: ReturnType<typeof setInterval> | undefined;
    let inflight: Promise<void> | undefined;
    let lastCtx: IdentityContext | undefined;
    let runStartedAt: number | undefined;
    let lastStopReason: string | undefined;
    let issues: number[] = [];

    const refreshInfo = () => {
      const s = sessionIdentity(lastCtx);
      reg.clearGauge("factory_agent_info");
      const issue = issues.length > 0 ? issues.join(",") : undefined;
      reg.set("factory_agent_info", { run, issue, session_id: s.session_id, cwd: s.cwd, branch: s.branch, model: s.model }, 1);
      for (const [signal, n] of Object.entries(droppedCounts())) reg.set("factory_telemetry_dropped_total", { signal }, n);
    };

    const push = (): Promise<void> => {
      if (inflight) return inflight;
      let out: Rendered;
      try {
        refreshInfo();
        out = reg.renderWithFresh(common, Date.now());
      } catch {
        return Promise.resolve();
      }
      inflight = postQuietly(url, out.body, "text/plain", timeoutMs)
        .then((ok) => {
          if (ok) reg.commit(out.fresh);
          else recordDropped("metrics", 1);
        })
        .finally(() => {
          inflight = undefined;
        });
      return inflight;
    };

    const ensureTimer = () => {
      if (timer) return;
      timer = setInterval(() => void push(), intervalMs);
      timer.unref?.();
    };

    subscribeContext(pi.events, (c) => {
      issues = c.issues;
    });

    subscribeTelemetry(pi.events, (f) => {
      if (!f.counter) return;
      reg.inc(f.counter.name, f.counter.labels);
      ensureTimer();
    });

    const on = (name: string, fn: (event: any, ctx: any) => void | Promise<void>) => {
      (pi.on as (n: string, h: (e: any, c: any) => Promise<void>) => void)(name, async (event, ctx) => {
        try {
          if (ctx) lastCtx = ctx;
          ensureTimer();
          await fn(event, ctx);
        } catch {
          // Telemetry must never break the agent.
        }
      });
    };

    on("session_start", () => {
      reg.set("factory_up", {}, 1);
      void push();
    });

    on("session_shutdown", async () => {
      if (timer) clearInterval(timer);
      timer = undefined;
      reg.set("factory_up", {}, 0);
      if (inflight) await inflight;
      await push();
    });

    on("agent_start", () => {
      reg.set("factory_up", {}, 1);
      runStartedAt ??= Date.now();
    });

    on("agent_settled", async (e) => {
      const outcome = e.aborted ? "aborted" : lastStopReason === "error" ? "error" : "completed";
      reg.inc("factory_agent_runs_total", { outcome });
      if (runStartedAt !== undefined) reg.observe("factory_agent_run_duration_seconds", { outcome }, (Date.now() - runStartedAt) / 1000);
      runStartedAt = undefined;
      lastStopReason = undefined;
      // Print/JSON modes can exit right after settling; push now.
      await push();
    });

    on("turn_end", (e) => {
      reg.inc("factory_turns_total", { outcome: e.outcome ?? "completed" });
    });

    on("message_end", (e) => {
      const m = e.message;
      if (!m || m.role !== "assistant") return;
      const model = m.provider ? `${m.provider}/${m.model}` : String(m.model);
      lastStopReason = m.stopReason;
      const u = m.usage;
      if (u) {
        reg.inc("factory_llm_tokens_total", { model, kind: "input" }, u.input ?? 0);
        reg.inc("factory_llm_tokens_total", { model, kind: "output" }, u.output ?? 0);
        reg.inc("factory_llm_tokens_total", { model, kind: "cache_read" }, u.cacheRead ?? 0);
        reg.inc("factory_llm_tokens_total", { model, kind: "cache_write" }, u.cacheWrite ?? 0);
        reg.inc("factory_llm_cost_usd_total", { model }, u.cost?.total ?? 0);
      }
      reg.inc("factory_llm_requests_total", { model, stop_reason: m.stopReason ?? "unknown" });
      if (typeof m.timestamp === "number") reg.observe("factory_llm_request_duration_seconds", { model }, (Date.now() - m.timestamp) / 1000);
      if (m.stopReason === "error") reg.inc("factory_errors_total", { kind: "llm" });
    });

    on("after_provider_response", (e) => {
      if (typeof e.status === "number" && e.status >= 400) reg.inc("factory_errors_total", { kind: "provider_http" });
    });

    on("tool_execution_end", (e) => {
      const tool = String(e.toolName ?? "unknown");
      const outcome = e.isError ? "error" : "ok";
      reg.inc("factory_tool_calls_total", { tool, outcome });
      if (typeof e.durationMs === "number") reg.observe("factory_tool_duration_seconds", { tool }, e.durationMs / 1000);
      if (e.isError) reg.inc("factory_errors_total", { kind: "tool" });
    });

    on("session_compact_failed", (e) => {
      if (!e.aborted) reg.inc("factory_errors_total", { kind: "compaction" });
    });

    // Nothing to count; registering keeps lastCtx (and so factory_agent_info.model) current.
    on("model_select", () => {});
  };
}

export default function telemetryMetrics(pi: ExtensionAPI): void {
  if (!telemetryEnabled()) return;
  createTelemetryMetrics()(pi);
}
