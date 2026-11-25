import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { makeEnv } from "./helpers";

const call = (env: any, init: RequestInit & { origin?: string } = {}, path = "/api/chat") => {
  const headers = new Headers(init.headers);
  if (init.origin) headers.set("Origin", init.origin);
  return worker.fetch(new Request(`https://bot.example.workers.dev${path}`, { ...init, headers }), env);
};

describe("router", () => {
  it("rejects sites that aren't on the allow-list", async () => {
    const { env } = makeEnv();
    const res = await call(env, { method: "POST", origin: "https://evil.example", body: "{}" });
    expect(res.status).toBe(403);
  });

  it("answers CORS preflight for allowed sites", async () => {
    const { env } = makeEnv();
    const res = await call(env, { method: "OPTIONS", origin: "https://www.example.com" });
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://www.example.com");
  });

  it("returns 429 when rate limited", async () => {
    const { env } = makeEnv({ CHAT_LIMITER: { limit: async () => ({ success: false }) } });
    const res = await call(env, { method: "POST", origin: "https://www.example.com", body: "{}" });
    expect(res.status).toBe(429);
  });

  it("includes the public support email in rate-limit and server errors", async () => {
    const limited = makeEnv({ CHAT_LIMITER: { limit: async () => ({ success: false }) } });
    const r1 = await call(limited.env, { method: "POST", origin: "https://www.example.com", body: "{}" });
    expect(await r1.json()).toMatchObject({ error: expect.stringContaining("email us at help@example.com"), supportEmail: "help@example.com" });

    // An unknown model setting makes the chat fail with a 502, like a provider outage would.
    const broken = makeEnv({ MODEL_PROVIDER: "nope" });
    const body = JSON.stringify({ messages: [{ role: "user", content: "hi" }] });
    const r2 = await call(broken.env, { method: "POST", origin: "https://www.example.com", body });
    expect(r2.status).toBe(502);
    expect(await r2.json()).toEqual({
      error: "Sorry, something went wrong on our side. Please try again in a moment, or email us at help@example.com.",
      supportEmail: "help@example.com",
    });
  });

  it("returns 400 for invalid chat bodies", async () => {
    const { env } = makeEnv();
    const res = await call(env, { method: "POST", origin: "https://www.example.com", body: JSON.stringify({ messages: [] }) });
    expect(res.status).toBe(400);
  });

  it("serves static assets for other paths", async () => {
    const { env } = makeEnv();
    const res = await call(env, {}, "/widget.js");
    expect(await res.text()).toBe("asset");
  });
});
