import { describe, expect, it, vi } from "vitest";
import { BadRequest, ESCALATED_PHRASE, handleChat, parseChatRequest, selectProvider, withSupportEmail } from "../src/chat";
import { currentTimeNote } from "../src/prompt";
import { KNOWLEDGE } from "../src/generated/knowledge";
import { createAnthropicClient, createClaudeProvider } from "../src/providers/claude";
import type { ChatProvider, ProviderResult } from "../src/providers/types";
import { createWorkersAiProvider } from "../src/providers/workersAi";
import { makeEnv } from "./helpers";

const escalationHistory = [
  { role: "user", content: "Do you sell gift cards?" },
  { role: "assistant", content: "I'm not sure, but the team can tell you. What's your name and email?" },
  { role: "user", content: "I'm Alex, alex@example.com" },
];
const toolInput = {
  name: "Alex",
  email: "alex@example.com",
  question: "Do you sell gift cards?",
  conversation_summary: "Asked about gift cards.",
};

function fakeProvider(result: ProviderResult): ChatProvider & { calls: any[] } {
  const calls: any[] = [];
  return { name: "fake", calls, generate: async (req) => { calls.push(req); return result; } };
}

describe("parseChatRequest", () => {
  it("drops a leading assistant greeting and merges same-role messages", () => {
    const r = parseChatRequest({
      messages: [
        { role: "assistant", content: "Hi!" },
        { role: "user", content: "a" },
        { role: "user", content: "b" },
      ],
    });
    expect(r.history).toEqual([{ role: "user", content: "a\n\nb" }]);
  });

  it("rejects bad input", () => {
    expect(() => parseChatRequest({})).toThrow(BadRequest);
    expect(() => parseChatRequest({ messages: [{ role: "system", content: "x" }] })).toThrow(BadRequest);
    expect(() => parseChatRequest({ messages: [{ role: "user", content: "x".repeat(4001) }] })).toThrow(BadRequest);
    expect(() =>
      parseChatRequest({ messages: [{ role: "user", content: "q" }, { role: "assistant", content: "a" }] }),
    ).toThrow(/last message/);
    const many = Array.from({ length: 41 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "x" }));
    expect(() => parseChatRequest({ messages: many })).toThrow(/too long/);
  });
});

describe("selectProvider (the model switch)", () => {
  it("picks Claude or Workers AI from MODEL_PROVIDER", () => {
    expect(selectProvider(makeEnv({ MODEL_PROVIDER: "claude" }).env).name).toBe("claude:claude-haiku-5-5");
    expect(selectProvider(makeEnv({ MODEL_PROVIDER: "workers-ai" }).env).name).toBe(
      "workers-ai:@cf/google/gemma-4-26b-a4b-it",
    );
    expect(() => selectProvider(makeEnv({ MODEL_PROVIDER: "gpt" }).env)).toThrow(/Unknown MODEL_PROVIDER/);
  });
});

describe("handleChat", () => {
  it("returns the model's answer, and only offers the escalation tool once the visitor has typed an email", async () => {
    const { env } = makeEnv();
    const p = fakeProvider({ text: "An access pass is £14.99.", toolCalls: [], stop: "end" });
    const r = await handleChat(env, parseChatRequest({ messages: [{ role: "user", content: "Price?" }] }), {
      clientKey: "k",
      provider: p,
    });
    expect(r.reply).toBe("An access pass is £14.99.");
    expect(r.escalated).toBe(false);
    expect(p.calls[0].tools).toEqual([]);
    await handleChat(env, parseChatRequest({ messages: escalationHistory }), { clientKey: "k", provider: p });
    expect(p.calls[1].tools.map((t: any) => t.name)).toEqual(["escalate_to_human"]);
    expect(p.calls[0].system).toContain(`<knowledge_base>\n${KNOWLEDGE}\n</knowledge_base>`); // content/ is in the prompt
    expect(p.calls[0].context).toMatch(/^Current UK time: \w+day, \d+ \w+ \d{4} at \d+ [ap]m\./);
    expect(p.calls[0].system).not.toContain("Current UK time"); // keeps the cached prompt stable
  });

  it("gives the current UK time, including summer time", () => {
    expect(currentTimeNote(new Date("2026-12-03T19:30:00Z"))).toContain("Thursday, 3 December 2026 at 7 pm");
    expect(currentTimeNote(new Date("2026-07-01T12:00:00Z"))).toContain("Wednesday, 1 July 2026 at 1 pm");
  });

  it("sends the email when the model calls the tool, and confirms to the visitor", async () => {
    const { env, sent } = makeEnv();
    const p = fakeProvider({ text: "", toolCalls: [{ name: "escalate_to_human", input: toolInput }], stop: "tool" });
    const r = await handleChat(env, parseChatRequest({ messages: escalationHistory }), { clientKey: "k", provider: p });
    expect(sent).toHaveLength(1);
    expect(r.escalated).toBe(true);
    expect(r.reply).toContain(ESCALATED_PHRASE);
    expect(r.reply).toContain("alex@example.com");
  });

  it("never sends a second email in the same conversation", async () => {
    const { env, sent } = makeEnv();
    const p = fakeProvider({ text: "", toolCalls: [{ name: "escalate_to_human", input: toolInput }], stop: "tool" });
    const history = [
      ...escalationHistory,
      { role: "assistant", content: `Thanks, Alex! ${ESCALATED_PHRASE} and they'll reply soon.` },
      { role: "user", content: "Send it again please" },
    ];
    await handleChat(env, parseChatRequest({ messages: history }), { clientKey: "k", provider: p });
    expect(p.calls[0].tools).toEqual([]);
    expect(sent).toHaveLength(0);
  });

  it("asks again when the model passes an email the visitor never typed", async () => {
    const { env, sent } = makeEnv();
    const p = fakeProvider({
      text: "",
      toolCalls: [{ name: "escalate_to_human", input: { ...toolInput, email: "made.up@example.com" } }],
      stop: "tool",
    });
    const r = await handleChat(env, parseChatRequest({ messages: escalationHistory }), { clientKey: "k", provider: p });
    expect(sent).toHaveLength(0);
    expect(r.escalated).toBe(false);
    expect(r.reply).toMatch(/email address doesn't look quite right/);
  });

  it("handles refusals with a safe message", async () => {
    const { env } = makeEnv();
    const p = fakeProvider({ text: "", toolCalls: [], stop: "refusal" });
    const r = await handleChat(env, parseChatRequest({ messages: [{ role: "user", content: "x" }] }), {
      clientKey: "k",
      provider: p,
    });
    expect(r.reply).toMatch(/can't help with that/);
  });
});

describe("support email in problem messages", () => {
  it("tells the visitor to email support when the escalation email can't be sent", async () => {
    const { env } = makeEnv({ EMAIL: { send: async () => { throw new Error("down"); } } });
    const p = fakeProvider({ text: "", toolCalls: [{ name: "escalate_to_human", input: toolInput }], stop: "tool" });
    const r = await handleChat(env, parseChatRequest({ messages: escalationHistory }), { clientKey: "k", provider: p });
    expect(r.escalated).toBe(false);
    expect(r.reply).toContain("or email us at help@example.com.");
    expect(r.supportEmail).toBe("help@example.com");
  });

  it("leaves messages unchanged when no public email is configured", () => {
    expect(withSupportEmail("Try again.", { PUBLIC_SUPPORT_EMAIL: " " })).toBe("Try again.");
    expect(withSupportEmail("Try again.", { PUBLIC_SUPPORT_EMAIL: "a@b.com" })).toBe("Try again, or email us at a@b.com.");
  });
});

describe("Claude provider", () => {
  it("sends Haiku 5.5 with a cached system prompt and strict tools via AI Gateway settings", async () => {
    const { env } = makeEnv();
    const create = vi.fn(async (_params: any) => ({
      stop_reason: "tool_use",
      content: [
        { type: "thinking", thinking: "" },
        { type: "text", text: "Passing this on." },
        { type: "tool_use", id: "t1", name: "escalate_to_human", input: toolInput },
      ],
    }));
    const provider = createClaudeProvider(env, { messages: { create } } as any);
    const r = await provider.generate({
      system: "SYS",
      context: "NOW",
      history: [{ role: "user", content: "hi" }],
      tools: [(await import("../src/escalate")).ESCALATE_TOOL],
    });
    const params = create.mock.calls[0][0];
    expect(params.model).toBe("claude-haiku-5-5");
    expect(params.output_config).toEqual({ effort: "low" });
    expect(params.system[0]).toEqual({ type: "text", text: "SYS", cache_control: { type: "ephemeral" } });
    expect(params.system[1]).toEqual({ type: "text", text: "NOW" }); // after the cache breakpoint
    expect(params.tools[0]).toMatchObject({ name: "escalate_to_human", strict: true });
    expect(params).not.toHaveProperty("temperature");
    expect(r).toEqual({ text: "Passing this on.", toolCalls: [{ name: "escalate_to_human", input: toolInput }], stop: "tool" });
  });

  it("never returns tool calls from a refused turn", async () => {
    const { env } = makeEnv();
    const create = vi.fn(async () => ({
      stop_reason: "refusal",
      content: [{ type: "tool_use", id: "t1", name: "escalate_to_human", input: {} }],
    }));
    const r = await createClaudeProvider(env, { messages: { create } } as any).generate({
      system: "S",
      history: [{ role: "user", content: "x" }],
      tools: [],
    });
    expect(r).toEqual({ text: "", toolCalls: [], stop: "refusal" });
  });
});

describe("createAnthropicClient (AI Gateway auth)", () => {
  async function headersFor(overrides: Record<string, unknown>) {
    const fetchMock = vi.fn(async (_url: any, _init?: any) =>
      Response.json({ id: "m", type: "message", role: "assistant", content: [], stop_reason: "end_turn", usage: {} }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { env } = makeEnv(overrides);
      await createAnthropicClient(env).messages.create({ model: "m", max_tokens: 1, messages: [{ role: "user", content: "hi" }] });
      const [url, init] = fetchMock.mock.calls[0];
      return { url: String(url), headers: new Headers(init?.headers) };
    } finally {
      vi.unstubAllGlobals();
    }
  }

  it("sends the Anthropic key as x-api-key (not Bearer) so the gateway doesn't bill credits", async () => {
    const { url, headers } = await headersFor({});
    expect(url).toBe("https://gateway.ai.cloudflare.com/v1/acct123/support-bot/anthropic/v1/messages");
    expect(headers.get("x-api-key")).toBe("sk-test");
    expect(headers.get("authorization")).toBeNull();
    expect(headers.get("cf-aig-authorization")).toBe("Bearer aig-test");
  });

  it("sends no provider key when ANTHROPIC_API_KEY is unset (BYOK / Unified Billing)", async () => {
    const { headers } = await headersFor({ ANTHROPIC_API_KEY: undefined });
    expect(headers.get("x-api-key")).toBeNull();
    expect(headers.get("authorization")).toBeNull();
  });
});

describe("Workers AI provider", () => {
  const run = (output: unknown) => {
    const { env } = makeEnv({ MODEL_PROVIDER: "workers-ai" });
    const ai = { run: vi.fn(async () => output) };
    return { provider: createWorkersAiProvider(env, ai), ai };
  };
  const req = async (output: unknown) => {
    const { provider, ai } = run(output);
    const { ESCALATE_TOOL } = await import("../src/escalate");
    const r = await provider.generate({ system: "SYS", history: [{ role: "user", content: "hi" }], tools: [ESCALATE_TOOL] });
    return { r, ai };
  };

  it("routes through AI Gateway and passes the system prompt and tools", async () => {
    const { ai } = await req({ response: "Hello!" });
    const [model, inputs, options] = (ai.run.mock.calls[0] as unknown) as [string, any, any];
    expect(model).toBe("@cf/google/gemma-4-26b-a4b-it");
    expect(inputs.messages[0]).toEqual({ role: "system", content: "SYS" });
    expect(inputs.tools[0]).toMatchObject({ type: "function", function: { name: "escalate_to_human" } });
    expect(inputs.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(options).toEqual({ gateway: { id: "support-bot" } });
  });

  it("reads OpenAI-style replies (GLM and other newer models)", async () => {
    const text = await req({ choices: [{ message: { content: "Ends 3pm Wed.", tool_calls: [] } }] });
    expect(text.r).toEqual({ text: "Ends 3pm Wed.", toolCalls: [], stop: "end" });
    const tool = await req({
      choices: [{ message: { content: "", tool_calls: [{ type: "function", function: { name: "escalate_to_human", arguments: JSON.stringify(toolInput) } }] } }],
    });
    expect(tool.r).toEqual({ text: "", toolCalls: [{ name: "escalate_to_human", input: toolInput }], stop: "tool" });
  });

  it("reads tool_calls with object or JSON-string arguments", async () => {
    const a = await req({ response: "", tool_calls: [{ name: "escalate_to_human", arguments: toolInput }] });
    expect(a.r.toolCalls).toEqual([{ name: "escalate_to_human", input: toolInput }]);
    const b = await req({ response: "", tool_calls: [{ name: "escalate_to_human", arguments: JSON.stringify(toolInput) }] });
    expect(b.r.toolCalls).toEqual([{ name: "escalate_to_human", input: toolInput }]);
  });

  it("recovers a tool call the model wrote as JSON text", async () => {
    const { r } = await req({ response: JSON.stringify({ name: "escalate_to_human", parameters: toolInput }) });
    expect(r).toEqual({ text: "", toolCalls: [{ name: "escalate_to_human", input: toolInput }], stop: "tool" });
  });

  it("reads Qwen3 replies that arrive in reasoning_content with content null", async () => {
    const msg = (reasoning_content: string) => ({ content: null, reasoning: reasoning_content, reasoning_content });
    const text = await req({ choices: [{ message: msg("Ends 3pm Wed."), finish_reason: "stop" }], response: null, tool_calls: [] });
    expect(text.r).toEqual({ text: "Ends 3pm Wed.", toolCalls: [], stop: "end" });
    const call = `<tool_call>\n${JSON.stringify({ name: "escalate_to_human", arguments: toolInput })}\n</tool_call>`;
    const tool = await req({ choices: [{ message: msg(call), finish_reason: "stop" }], response: null, tool_calls: [] });
    expect(tool.r).toEqual({ text: "", toolCalls: [{ name: "escalate_to_human", input: toolInput }], stop: "tool" });
  });

  it("never shows reasoning from a reply that was cut off", async () => {
    const { r } = await req({ choices: [{ message: { content: null, reasoning_content: "Let me think..." }, finish_reason: "length" }] });
    expect(r.text).toBe("");
  });
});
