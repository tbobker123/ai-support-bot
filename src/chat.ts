import type { AppEnv } from "./env";
import { ESCALATE_TOOL, escalate, visitorHasGivenEmail, type EscalationOutcome } from "./escalate";
import { ESCALATE_TOOL_NAME, buildSystemPrompt, currentTimeNote } from "./prompt";
import { createClaudeProvider } from "./providers/claude";
import type { ChatProvider, ChatTurn } from "./providers/types";
import { createWorkersAiProvider } from "./providers/workersAi";

export const LIMITS = {
  maxMessages: 40,
  maxUserChars: 4000,
  maxAssistantChars: 8000,
  maxPageUrlChars: 500,
};

/** Text the bot uses once an email has been sent. Also used to detect "already escalated". */
export const ESCALATED_PHRASE = "I've passed your question to our team";

export interface ChatRequest {
  history: ChatTurn[];
  pageUrl?: string;
  escalated: boolean;
}

export interface ChatResponse {
  reply: string;
  escalated: boolean;
  provider: string;
  /** Public support address, so the widget can show it if a later request fails outright. */
  supportEmail?: string;
}

/** The public support address, or undefined if it isn't configured. */
export function publicSupportEmail(env: Pick<AppEnv, "PUBLIC_SUPPORT_EMAIL">): string | undefined {
  const email = env.PUBLIC_SUPPORT_EMAIL?.trim();
  return email ? email : undefined;
}

/** Appends "…, or email us at X." to a problem message, so visitors are never left stuck. */
export function withSupportEmail(message: string, env: Pick<AppEnv, "PUBLIC_SUPPORT_EMAIL">): string {
  const email = publicSupportEmail(env);
  return email ? `${message.replace(/\.$/, "")}, or email us at ${email}.` : message;
}

export class BadRequest extends Error {}

/** Validates and normalises the widget's request body. */
export function parseChatRequest(body: unknown): ChatRequest {
  if (!body || typeof body !== "object") throw new BadRequest("Body must be a JSON object.");
  const { messages, pageUrl, escalated } = body as Record<string, unknown>;
  if (!Array.isArray(messages) || messages.length === 0) throw new BadRequest("messages must be a non-empty array.");
  if (messages.length > LIMITS.maxMessages) {
    throw new BadRequest(`This conversation is too long. Please start a new chat.`);
  }

  const history: ChatTurn[] = [];
  for (const m of messages) {
    const role = (m as Record<string, unknown>)?.role;
    const content = (m as Record<string, unknown>)?.content;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") {
      throw new BadRequest("Each message needs role 'user' or 'assistant' and string content.");
    }
    const text = content.trim();
    if (!text) continue;
    const max = role === "user" ? LIMITS.maxUserChars : LIMITS.maxAssistantChars;
    if (text.length > max) throw new BadRequest(`Messages must be under ${max} characters.`);
    const prev = history[history.length - 1];
    // Models expect alternating roles: merge consecutive messages from the same side.
    if (prev && prev.role === role) prev.content += `\n\n${text}`;
    else history.push({ role, content: text });
  }
  // The conversation must start with the visitor (the widget's greeting is display-only).
  while (history.length && history[0].role === "assistant") history.shift();
  if (history.length === 0 || history[history.length - 1].role !== "user") {
    throw new BadRequest("The last message must be from the user.");
  }

  return {
    history,
    pageUrl: typeof pageUrl === "string" ? pageUrl.slice(0, LIMITS.maxPageUrlChars) : undefined,
    escalated: escalated === true,
  };
}

export function selectProvider(env: AppEnv): ChatProvider {
  const choice = (env.MODEL_PROVIDER || "claude").trim().toLowerCase();
  if (choice === "workers-ai" || choice === "workersai" || choice === "free") return createWorkersAiProvider(env);
  if (choice === "claude") return createClaudeProvider(env);
  throw new Error(`Unknown MODEL_PROVIDER "${env.MODEL_PROVIDER}". Use "claude" or "workers-ai".`);
}

function escalationReply(env: AppEnv, outcome: EscalationOutcome, name?: string, email?: string): string {
  switch (outcome) {
    case "sent":
      return `Thanks, ${name}! ${ESCALATED_PHRASE} and they'll reply to ${email} as soon as they can. Is there anything else I can help with in the meantime?`;
    case "missing_details":
      return "I'm not able to answer that here, but our team can help. Could you tell me your name and email address so they can get back to you?";
    case "invalid_email":
    case "email_not_from_visitor":
      return "Sorry, that email address doesn't look quite right. Could you type it again so the team can reply to you?";
    case "invalid_name":
      return "Could you tell me your name, so the team knows who they're replying to?";
    case "rate_limited":
      return withSupportEmail("We've just received a few requests from you. Please wait a minute and try again.", env);
    case "send_failed":
      return withSupportEmail("Sorry, I couldn't pass your message on just now because of a technical problem. Please try again in a few minutes.", env);
  }
}

export async function handleChat(
  env: AppEnv,
  req: ChatRequest,
  opts: { clientKey: string; provider?: ChatProvider },
): Promise<ChatResponse> {
  const provider = opts.provider ?? selectProvider(env);
  const alreadyEscalated =
    req.escalated || req.history.some((t) => t.role === "assistant" && t.content.includes(ESCALATED_PHRASE));

  const result = await provider.generate({
    system: buildSystemPrompt(env.BOT_NAME || "Support Assistant"),
    context: currentTimeNote(),
    history: req.history,
    // Only offer the tool once the visitor has typed an email: it can't succeed before then, and
    // open models (Llama) otherwise call it eagerly instead of answering from the knowledge base.
    // Once an email has gone out, take the tool away so it can't be sent twice.
    tools: !alreadyEscalated && visitorHasGivenEmail(req.history) ? [ESCALATE_TOOL] : [],
  });

  if (result.stop === "refusal") {
    return {
      reply: withSupportEmail(
        "Sorry, I can't help with that here. If you'd like the team to follow up, just share your name and email address.",
        env,
      ),
      escalated: alreadyEscalated,
      provider: provider.name,
      supportEmail: publicSupportEmail(env),
    };
  }

  const call = result.toolCalls.find((c) => c.name === ESCALATE_TOOL_NAME);
  if (call && !alreadyEscalated) {
    const { outcome, name, email } = await escalate(env, call.input, req.history, {
      pageUrl: req.pageUrl,
      clientKey: opts.clientKey,
    });
    return {
      reply: escalationReply(env, outcome, name, email),
      escalated: outcome === "sent",
      provider: provider.name,
      supportEmail: publicSupportEmail(env),
    };
  }

  const reply =
    result.text ||
    "Sorry, I didn't quite get that. Could you rephrase your question? If you'd prefer, I can pass it to our team instead.";
  return { reply, escalated: alreadyEscalated, provider: provider.name, supportEmail: publicSupportEmail(env) };
}
