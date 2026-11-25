import type { AppEnv } from "../env";
import type { ChatProvider, GenerateRequest, ProviderResult, ToolCall, ToolSpec } from "./types";

interface WorkersAiToolCall {
  name?: string;
  arguments?: unknown;
  /** OpenAI-style tool calls nest the name and arguments under `function`. */
  function?: { name?: string; arguments?: unknown };
}

interface WorkersAiUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  neurons?: number;
}

/**
 * Workers AI returns one of two shapes depending on the model: the classic one
 * (`response`, `tool_calls`) used by Llama, or the OpenAI chat-completions one
 * (`choices[0].message`) used by newer models such as GLM. Some models return both.
 */
interface WorkersAiOutput {
  response?: string | null;
  tool_calls?: WorkersAiToolCall[] | null;
  choices?:
    | {
        message?: {
          content?: string | null;
          reasoning_content?: string | null;
          reasoning?: string | null;
          tool_calls?: WorkersAiToolCall[] | null;
        } | null;
        finish_reason?: string | null;
      }[]
    | null;
  usage?: WorkersAiUsage | null;
}

/** The subset of the Workers AI binding this provider uses (lets tests pass a fake). */
export interface AiRunner {
  run(model: string, inputs: Record<string, unknown>, options?: Record<string, unknown>): Promise<unknown>;
}

function toObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      /* not JSON */
    }
  }
  return {};
}

/**
 * Open models sometimes write the tool call as JSON in the reply text instead of using
 * tool_calls, e.g. {"name": "escalate_to_human", "parameters": {...}}. Recover those.
 */
function toolCallFromText(text: string, tools: ToolSpec[]): ToolCall | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  const obj = toObject(match[0]);
  const name = typeof obj.name === "string" ? obj.name : undefined;
  if (!name || !tools.some((t) => t.name === name)) return null;
  return { name, input: toObject(obj.parameters ?? obj.arguments ?? obj.input) };
}

export function createWorkersAiProvider(env: AppEnv, ai: AiRunner = env.AI as unknown as AiRunner): ChatProvider {
  const model = env.WORKERS_AI_MODEL || "@cf/google/gemma-4-26b-a4b-it";
  const gatewayId = env.AI_GATEWAY_ID && !env.AI_GATEWAY_ID.startsWith("YOUR_") ? env.AI_GATEWAY_ID : undefined;

  return {
    name: `workers-ai:${model}`,
    async generate({ system, context, history, tools }: GenerateRequest): Promise<ProviderResult> {
      const inputs: Record<string, unknown> = {
        messages: [{ role: "system", content: context ? `${system}\n\n${context}` : system }, ...history],
        max_tokens: 1024,
        // Reasoning models (e.g. GLM 4.7 Flash) think by default: that took ~80s per reply and
        // gave worse answers in testing. Models without a thinking mode ignore this.
        chat_template_kwargs: { enable_thinking: false },
      };
      if (tools.length > 0) {
        // OpenAI-style tool definitions: accepted by both Llama and the newer models.
        inputs.tools = tools.map((t) => ({
          type: "function",
          function: { name: t.name, description: t.description, parameters: t.parameters },
        }));
      }

      const raw = (await ai.run(model, inputs, gatewayId ? { gateway: { id: gatewayId } } : undefined)) as WorkersAiOutput;
      const choice = raw?.choices?.[0];
      const message = choice?.message;

      // One line per call so token use (and cost) shows up in Workers logs.
      console.log(
        JSON.stringify({
          event: "llm_usage",
          model,
          input: raw?.usage?.prompt_tokens,
          output: raw?.usage?.completion_tokens,
          neurons: raw?.usage?.neurons,
        }),
      );

      let text = (message?.content ?? raw?.response ?? "").trim();
      // Qwen3 on Workers AI, with thinking off, returns the whole reply (and any tool call, as
      // <tool_call>{...}</tool_call> text) in `reasoning_content` and leaves `content` null.
      // Only use it when the reply finished normally, so a cut-off chain of thought never leaks.
      if (!text && choice?.finish_reason === "stop") {
        text = (message?.reasoning_content ?? message?.reasoning ?? "").trim();
      }
      const rawCalls = message?.tool_calls?.length ? message.tool_calls : (raw?.tool_calls ?? []);
      let toolCalls: ToolCall[] = rawCalls
        .map((c) => ({ name: c?.function?.name ?? c?.name, args: c?.function?.arguments ?? c?.arguments }))
        .filter((c): c is { name: string; args: unknown } => typeof c.name === "string")
        .map((c) => ({ name: c.name, input: toObject(c.args) }));

      if (toolCalls.length === 0 && tools.length > 0) {
        const recovered = toolCallFromText(text, tools);
        if (recovered) {
          toolCalls = [recovered];
          text = "";
        }
      }

      return { text, toolCalls, stop: toolCalls.length > 0 ? "tool" : "end" };
    },
  };
}
