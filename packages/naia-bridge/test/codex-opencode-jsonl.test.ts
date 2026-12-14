import { describe, expect, it } from "vitest";
import { createCodexJsonlLineParser, createOpencodeJsonlLineParser } from "../src/adapters.js";

describe("Codex and OpenCode JSONL output", () => {
  it("emits only completed Codex agent messages and ignores protocol or plain lines", () => {
    const deltas: string[] = [];
    const parser = createCodexJsonlLineParser({ onDelta: (value) => deltas.push(value) });
    parser.feedLine( JSON.stringify({ type: "thread.started", thread_id: "t_1" }), true);
    parser.feedLine( JSON.stringify({ type: "turn.started" }), true);
    parser.feedLine( JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Codex answer" } }), true);
    parser.feedLine("ordinary noise", true);
    parser.feedLine("{partial", false);
    expect(deltas).toEqual(["Codex answer"]);
  });

  it("emits OpenCode text parts and deltas but drops step metadata and malformed frames", () => {
    const deltas: string[] = [];
    const parser = createOpencodeJsonlLineParser({ onDelta: (value) => deltas.push(value) });
    parser.feedLine(JSON.stringify({ type: "step-start", sessionID: "s" }), true);
    parser.feedLine(JSON.stringify({ type: "text", part: { type: "text", text: "OpenCode answer" } }), true);
    parser.feedLine(JSON.stringify({ type: "text-delta", delta: " continued" }), true);
    parser.feedLine("{partial", false);
    parser.feedLine("plain output", true);
    expect(deltas).toEqual(["OpenCode answer", " continued"]);
  });
});
