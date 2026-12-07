# checklist

Gives the lead a `checklist` tool that records its todo checklist verbatim in the transcript. Text a model writes between tool calls can reach the transcript only as a summary, but tool inputs are kept as written, so a checklist recorded here survives.

- **Tool `checklist`** `{ items: string[] }`: one string per item, keeping playbook step numbers (`1. ...`); a step not done stays as `<n>. skip: <reason>`. Returns the items, one per line.

`scripts/lead-conformance.mjs` reads a `checklist` call as checklist text, so it counts for R2 (playbook-copied) in the grade and in `lead-gate`.

Test: `pnpm test`.
