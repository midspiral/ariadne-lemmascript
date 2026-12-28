/**
 * LLM Adapter Seam for `metachord-lemmascript`
 *
 * Maps the exact projected `SessionEvent[]` emitted by `context-projector` directly to
 * OpenAI `/v1/responses` `input` items (1-to-1 with `user`, `assistant`, `function_call`,
 * `function_call_output`, `compaction`), plus a deterministic scripted client for offline tests.
 */

import type { SessionEvent } from "./meta_harness.ts";

export interface LlmToolDef {
  readonly name: string;
  readonly description: string;
  readonly parameters: Readonly<Record<string, unknown>>;
}

export interface LlmToolCall {
  readonly callId: string;
  readonly name: string;
  readonly rawArguments: string;
  readonly args: Record<string, unknown>;
  readonly parseError?: string;
}

export interface LlmRequest {
  readonly instructions: string;
  readonly projectedEvents: readonly SessionEvent[];
  readonly tools: readonly LlmToolDef[];
}

export interface LlmResponse {
  readonly text: string;
  readonly toolCalls: readonly LlmToolCall[];
  readonly usage?: Record<string, unknown>;
}

export interface LlmClient {
  readonly model: string;
  complete(req: LlmRequest): Promise<LlmResponse>;
}

export function serializeEventsToResponsesInput(
  events: readonly SessionEvent[],
): Array<Record<string, unknown>> {
  const input: Array<Record<string, unknown>> = [];
  for (const ev of events) {
    if (ev.kind === "user") {
      input.push({ type: "message", role: "user", content: ev.content });
    } else if (ev.kind === "assistant") {
      input.push({ type: "message", role: "assistant", content: ev.content });
    } else if (ev.kind === "compaction") {
      input.push({ type: "message", role: "developer", content: `[Compaction summary]\n${ev.content}` });
    } else if (ev.kind === "tool_call") {
      const parsed = parseToolCallContent(ev.content);
      input.push({
        type: "function_call",
        call_id: ev.toolCallId ?? `call_${ev.seq}`,
        name: parsed.name,
        arguments: parsed.rawArguments,
      });
    } else if (ev.kind === "tool_result") {
      input.push({
        type: "function_call_output",
        call_id: ev.toolCallId ?? `call_${ev.seq}`,
        output: ev.content,
      });
    }
  }
  return input;
}

export function formatToolCallContent(name: string, rawArguments: string): string {
  return JSON.stringify({ name, arguments: rawArguments });
}

export function parseToolCallContent(content: string): { name: string; rawArguments: string } {
  try {
    const obj = JSON.parse(content) as { name?: unknown; arguments?: unknown };
    return {
      name: typeof obj.name === "string" ? obj.name : "unknown",
      rawArguments: typeof obj.arguments === "string" ? obj.arguments : "{}",
    };
  } catch {
    return { name: "unknown", rawArguments: "{}" };
  }
}

interface ResponsesOutputItem {
  type?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  content?: Array<{ type?: string; text?: string }>;
}

interface ResponsesBody {
  output?: ResponsesOutputItem[];
  usage?: Record<string, unknown>;
}

export function createOpenAIResponsesClient(options: {
  apiKey: string;
  model: string;
  baseUrl?: string;
  reasoningEffort?: string;
  timeoutMs?: number;
}): LlmClient {
  const baseUrl = (options.baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "");
  const timeoutMs = options.timeoutMs ?? 180_000;

  return {
    model: options.model,
    async complete(req: LlmRequest): Promise<LlmResponse> {
      const body: Record<string, unknown> = {
        model: options.model,
        instructions: req.instructions,
        input: serializeEventsToResponsesInput(req.projectedEvents),
        tools: req.tools.map((t) => ({
          type: "function",
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        })),
      };
      if (options.reasoningEffort && options.reasoningEffort !== "none") {
        body.reasoning = { effort: options.reasoningEffort };
      }

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(new Error(`Responses API timeout (${timeoutMs}ms)`)), timeoutMs);
      try {
        const res = await fetch(`${baseUrl}/responses`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${options.apiKey}`,
          },
          signal: ctrl.signal,
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          throw new Error(`Responses API HTTP ${res.status}: ${await res.text()}`);
        }
        const data = (await res.json()) as ResponsesBody;
        const output = Array.isArray(data.output) ? data.output : [];
        const texts: string[] = [];
        const toolCalls: LlmToolCall[] = [];

        for (const item of output) {
          if (item.type === "function_call" && item.name && item.call_id) {
            const rawArguments = item.arguments ?? "{}";
            let args: Record<string, unknown> = {};
            let parseError: string | undefined;
            try {
              const parsed = JSON.parse(rawArguments);
              if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                args = parsed as Record<string, unknown>;
              } else {
                parseError = "Tool arguments must be a JSON object";
              }
            } catch (err) {
              parseError = err instanceof Error ? err.message : String(err);
            }
            toolCalls.push({ callId: item.call_id, name: item.name, rawArguments, args, parseError });
          } else if (item.type === "message" && Array.isArray(item.content)) {
            const joined = item.content
              .map((c) => (typeof c.text === "string" ? c.text : ""))
              .join("\n")
              .trim();
            if (joined) texts.push(joined);
          }
        }
        return { text: texts.join("\n"), toolCalls, usage: data.usage };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function createScriptedLlmClient(
  handler: (req: LlmRequest, callIndex: number) => LlmResponse | Promise<LlmResponse>,
  model = "scripted-mock",
): LlmClient {
  let idx = 0;
  return {
    model,
    async complete(req) {
      return await handler(req, idx++);
    },
  };
}
