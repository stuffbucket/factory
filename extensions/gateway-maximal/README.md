# gateway-maximal

Registers the Maximal model gateway as pi provider **`maximal`**.

- Endpoint: `FACTORY_GATEWAY_URL` (default `http://localhost:4141`).
- Models are discovered from the gateway's `/v1/models` at startup and on `/model` refresh, so
  the list always matches what the gateway serves. Select one as `maximal/<id>`, e.g.
  `--model maximal/claude-opus-5-5-20260301`.
- Two optional lookups refine each model: `/v1/models` with `anthropic-version` (image and thinking
  support) and `/v1/models?client_version=0` (which models are served on `/responses`, and their
  reasoning efforts). If either fails, discovery continues with defaults and logs what was lost.
- Wire API per model: `/responses` models use `openai-responses`; Anthropic models use
  `anthropic-messages`; the rest use `openai-completions` with `max_tokens`.
- Prices come from pi's built-in model registry (the first-party provider, then `github-copilot`;
  a trailing `-YYYYMMDD` is stripped). A model with no registry price reports $0 and is named once
  on stderr at discovery.
- If the gateway is down at startup the provider still registers with no models.

`models.ts` holds the pure catalog mapping; `index.ts` does the fetching and registration.

Ported from pstack's `localhost-4141` extension and Tau's `gateway-models.ts`.

Test: `pnpm test` (uses a local fake `/v1/models` server; the live-gateway case skips when
the gateway is unreachable).
