/**
 * Test helpers shared by extension tests: a local HTTP server that records requests,
 * and a fake `pi` ExtensionAPI that records `pi.on` handlers so tests can fire events.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createEventBus, type EventBusController } from "@earendil-works/pi-coding-agent";

export interface CapturedRequest {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: string;
}

export interface CaptureServer {
  url: string;
  requests: CapturedRequest[];
  /** Status to reply with (default 204). */
  status: number;
  close(): Promise<void>;
}

export async function captureServer(): Promise<CaptureServer> {
  const requests: CapturedRequest[] = [];
  const state = { status: 204 };
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      requests.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
      res.statusCode = state.status;
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    get status() {
      return state.status;
    },
    set status(v: number) {
      state.status = v;
    },
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

/** A URL nothing listens on. */
export async function deadUrl(): Promise<string> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise<void>((r) => s.close(() => r()));
  return `http://127.0.0.1:${port}`;
}

type Handler = (event: any, ctx: any) => unknown;

export interface FakePi {
  api: any;
  events: EventBusController;
  handlers: Map<string, Handler[]>;
  /** Fire an event at every handler registered for it, awaiting each; returns their results. */
  emit(name: string, event: Record<string, unknown>, ctx?: unknown): Promise<unknown[]>;
}

export function fakePi(): FakePi {
  const handlers = new Map<string, Handler[]>();
  const events = createEventBus();
  const api = {
    events,
    on(name: string, h: Handler) {
      const list = handlers.get(name) ?? [];
      list.push(h);
      handlers.set(name, list);
    },
  };
  return {
    api,
    events,
    handlers,
    async emit(name, event, ctx = fakeCtx()) {
      const out: unknown[] = [];
      for (const h of handlers.get(name) ?? []) out.push(await h({ type: name, ...event }, ctx));
      return out;
    },
  };
}

export function fakeCtx(overrides: Record<string, unknown> = {}) {
  return {
    cwd: process.cwd(),
    sessionManager: { getSessionId: () => "sess-test-1" },
    model: { provider: "local", id: "claude-haiku-5-5" },
    ...overrides,
  };
}

/** A realistic finalized assistant message (pi-ai AssistantMessage). */
export function assistantMessage(overrides: Record<string, unknown> = {}) {
  return {
    role: "assistant",
    content: [{ type: "text", text: "secret answer text" }],
    api: "anthropic-messages",
    provider: "local",
    model: "claude-haiku-5-5",
    usage: {
      input: 1200,
      output: 80,
      cacheRead: 300,
      cacheWrite: 50,
      totalTokens: 1630,
      cost: { input: 0.0012, output: 0.0004, cacheRead: 0.00003, cacheWrite: 0.00006, total: 0.00169 },
    },
    stopReason: "toolUse",
    timestamp: Date.now() - 750,
    ...overrides,
  };
}

/** Drive one realistic run: agent_start, a turn with one bash tool call, a final turn, settle. */
export async function driveRun(pi: FakePi, opts: { toolError?: boolean } = {}) {
  await pi.emit("session_start", { reason: "startup" });
  await pi.emit("before_agent_start", { messageType: "user", prompt: "run: echo hello (secret prompt)", systemPrompt: "", systemPromptOptions: {} });
  await pi.emit("agent_start", {});
  await pi.emit("turn_start", { turnIndex: 0, timestamp: Date.now() });
  await pi.emit("after_provider_response", { status: 200, headers: {} });
  await pi.emit("message_end", { message: assistantMessage() });
  await pi.emit("tool_execution_start", { toolCallId: "call_1", toolName: "bash", args: { command: "echo secret-arg" } });
  await pi.emit("tool_execution_end", {
    toolCallId: "call_1",
    toolName: "bash",
    result: { content: [{ type: "text", text: opts.toolError ? "bash: boom: command not found" : "hello" }] },
    isError: !!opts.toolError,
    durationMs: 42,
  });
  await pi.emit("turn_end", { turnIndex: 0, message: assistantMessage(), toolResults: [{}], outcome: "completed" });
  await pi.emit("turn_start", { turnIndex: 1, timestamp: Date.now() });
  await pi.emit("message_end", { message: assistantMessage({ stopReason: "stop", content: [{ type: "text", text: "done" }] }) });
  await pi.emit("turn_end", { turnIndex: 1, message: assistantMessage({ stopReason: "stop" }), toolResults: [], outcome: "completed" });
  await pi.emit("agent_end", { messages: [{}, {}, {}] });
  await pi.emit("agent_settled", { aborted: false });
}
