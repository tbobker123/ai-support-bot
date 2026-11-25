import Anthropic from "@anthropic-ai/sdk";
import type { AppEnv } from "../env";
import type { ChatProvider, GenerateRequest, ProviderResult, ToolCall } from "./types";

/** The subset of the Anthropic client this provider uses (lets tests pass a fake). */
export type MessagesClient = Pick<Anthropic, "messages">;

/**
 * Creates the Anthropic client. Requests go through Cloudflare AI Gateway
 * (logging, analytics, rate limits) when CF_ACCOUNT_ID and AI_GATEWAY_ID are set.
 */
export function createAnthropicClient(env: AppEnv): Anthropic {
  const useGateway = Boolean(env.CF_ACCOUNT_ID && env.AI_GATEWAY_ID && !env.CF_ACCOUNT_ID.startsWith("YOUR_"));
  const defaultHeaders: Record<string, string | null> = {};
  if (useGateway && env.CF_AIG_TOKEN) {
    defaultHeaders["cf-aig-authorization"] = `Bearer ${env.CF_AIG_TOKEN}`;
  }
  // No ANTHROPIC_API_KEY: rely on a key stored in AI Gateway (BYOK) or Unified Billing.
  // The SDK needs a non-empty apiKey, so send a placeholder and strip the provider auth headers.
  if (!env.ANTHROPIC_API_KEY) {
    defaultHeaders["x-api-key"] = null;
    defaultHeaders["authorization"] = null;
  } else if (useGateway) {
    // The SDK sends the key as `authorization: Bearer …`, which AI Gateway doesn't treat as
    // provider credentials (it falls back to Unified Billing credits → 402). Send `x-api-key`.
    defaultHeaders["x-api-key"] = env.ANTHROPIC_API_KEY;
    defaultHeaders["authorization"] = null;
  }
  return new Anthropic({
    apiKey: env.ANTHROPIC_API_KEY || "stored-in-ai-gateway",
    baseURL: useGateway
      ? `https://gateway.ai.cloudflare.com/v1/${env.CF_ACCOUNT_ID}/${env.AI_GATEWAY_ID}/anthropic`
      : undefined,
    defaultHeaders,
    maxRetries: 2,
    timeout: 30_000,
  });
}

export function createClaudeProvider(env: AppEnv, client: MessagesClient = createAnthropicClient(env)): ChatProvider {
  const model = env.CLAUDE_MODEL || "claude-haiku-5-5";

  return {
    name: `claude:${model}`,
    async generate({ system, context, history, tools }: GenerateRequest): Promise<ProviderResult> {
      const response = await client.messages.create({
        model,
        max_tokens: 2048,
        // Chat replies don't need deep reasoning; low effort keeps them fast and cheap.
        output_config: { effort: "low" },
        // The system prompt (instructions + all FAQs) is identical on every request: cache it.
        // The changing context (current time) goes in a second block after the cache breakpoint.
        system: [
          { type: "text", text: system, cache_control: { type: "ephemeral" } },
          ...(context ? [{ type: "text" as const, text: context }] : []),
        ],
        messages: history.map((turn) => ({ role: turn.role, content: turn.content })),
        ...(tools.length > 0
          ? {
              tools: tools.map(
                (t): Anthropic.Tool => ({
                  name: t.name,
                  description: t.description,
                  input_schema: t.parameters,
                  strict: true,
                }),
              ),
            }
          : {}),
      });

      // One line per call so token use (and cost) shows up in Workers logs.
      const u = response.usage;
      console.log(
        JSON.stringify({
          event: "llm_usage",
          model,
          input: u?.input_tokens,
          cacheRead: u?.cache_read_input_tokens,
          cacheWrite: u?.cache_creation_input_tokens,
          output: u?.output_tokens,
        }),
      );

      const text = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();

      if (response.stop_reason === "refusal") {
        // A refusal can cut a tool call off mid-input; never run tools from this turn.
        return { text, toolCalls: [], stop: "refusal" };
      }
      if (response.stop_reason === "max_tokens") {
        return { text, toolCalls: [], stop: "max_tokens" };
      }

      const toolCalls: ToolCall[] = response.content
        .filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use")
        .map((b) => ({ name: b.name, input: (b.input ?? {}) as Record<string, unknown> }));

      return { text, toolCalls, stop: toolCalls.length > 0 ? "tool" : "end" };
    },
  };
}
