import { vi } from "vitest";
import type { AppEnv } from "../src/env";

export function makeEnv(overrides: Partial<Record<keyof AppEnv, unknown>> = {}) {
  const sent: unknown[] = [];
  const env = {
    MODEL_PROVIDER: "claude",
    CLAUDE_MODEL: "claude-haiku-5-5",
    WORKERS_AI_MODEL: "@cf/google/gemma-4-26b-a4b-it",
    CF_ACCOUNT_ID: "acct123",
    AI_GATEWAY_ID: "support-bot",
    EMAIL_FROM: "bot@example.com",
    SUPPORT_INBOX: "owner@gmail.com",
    PUBLIC_SUPPORT_EMAIL: "help@example.com",
    ALLOWED_ORIGINS: "https://www.example.com",
    BOT_NAME: "Test Bot",
    ANTHROPIC_API_KEY: "sk-test",
    CF_AIG_TOKEN: "aig-test",
    EMAIL: { send: vi.fn(async (msg: unknown) => { sent.push(msg); return { messageId: "m1" }; }) },
    CHAT_LIMITER: { limit: vi.fn(async () => ({ success: true })) },
    ESCALATION_LIMITER: { limit: vi.fn(async () => ({ success: true })) },
    AI: { run: vi.fn() },
    ASSETS: { fetch: vi.fn(async () => new Response("asset")) },
    ...overrides,
  } as unknown as AppEnv;
  return { env, sent };
}
