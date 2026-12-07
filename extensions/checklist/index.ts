/**
 * checklist: record the lead's todo checklist verbatim in the transcript.
 * Text written between tool calls can come back only as a summary; tool inputs never are.
 */
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI): void {
  pi.registerTool({
    name: "checklist",
    label: "Checklist",
    description:
      "Record or update your todo checklist, one string per item. Keep playbook step numbers (`1. ...`); " +
      "a step you will not do stays as `<n>. skip: <reason>`. Use this instead of writing the checklist as text, " +
      "because text written between tool calls is returned only as a summary.",
    promptSnippet: "Record your todo checklist (e.g. a playbook's numbered steps) verbatim, one item per string",
    parameters: Type.Object({ items: Type.Array(Type.String(), { minItems: 1 }) }),
    async execute(_id, p) {
      return { content: [{ type: "text", text: p.items.join("\n") }], details: { items: p.items } };
    },
  });
}
