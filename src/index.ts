import { BadRequest, handleChat, parseChatRequest, publicSupportEmail, withSupportEmail } from "./chat";
import type { AppEnv } from "./env";

function allowedOrigin(request: Request, env: AppEnv): string | null {
  const origin = request.headers.get("Origin");
  if (!origin) return null;
  const self = new URL(request.url).origin;
  if (origin === self) return origin;
  const allowed = (env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim().replace(/\/$/, ""))
    .filter(Boolean);
  if (allowed.includes("*") || allowed.includes(origin)) return origin;
  return null;
}

function corsHeaders(origin: string | null): Record<string, string> {
  if (!origin) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(data: unknown, status: number, origin: string | null): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...corsHeaders(origin) },
  });
}

export default {
  async fetch(request: Request, env: AppEnv): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return json({ ok: true, provider: env.MODEL_PROVIDER }, 200, null);
    }

    if (url.pathname === "/api/chat") {
      const origin = allowedOrigin(request, env);
      const hasOrigin = request.headers.has("Origin");
      // Browsers always send Origin on cross-site requests; reject sites not on the allow-list.
      const supportEmail = publicSupportEmail(env);
      if (hasOrigin && !origin) {
        return json({ error: withSupportEmail("This site is not allowed to use the chat.", env), supportEmail }, 403, null);
      }

      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, origin);

      const clientKey = request.headers.get("CF-Connecting-IP") || "unknown";
      const { success } = await env.CHAT_LIMITER.limit({ key: clientKey });
      if (!success) {
        return json(
          { error: withSupportEmail("You're sending messages too quickly. Please wait a moment and try again.", env), supportEmail },
          429,
          origin,
        );
      }

      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return json({ error: "Invalid JSON" }, 400, origin);
      }

      try {
        const chatReq = parseChatRequest(body);
        const result = await handleChat(env, chatReq, { clientKey });
        return json(result, 200, origin);
      } catch (err) {
        if (err instanceof BadRequest) return json({ error: err.message }, 400, origin);
        console.error("chat failed", err instanceof Error ? `${err.name}: ${err.message}` : String(err));
        return json(
          { error: withSupportEmail("Sorry, something went wrong on our side. Please try again in a moment.", env), supportEmail },
          502,
          origin,
        );
      }
    }

    if (url.pathname.startsWith("/api/")) return json({ error: "Not found" }, 404, null);
    if (url.pathname === "/") return Response.redirect(new URL("/demo", url).toString(), 302);
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<AppEnv>;
