import type { AppEnv } from "./env";
import { ESCALATE_TOOL_NAME } from "./prompt";
import type { ChatTurn, ToolSpec } from "./providers/types";

export const ESCALATE_TOOL: ToolSpec = {
  name: ESCALATE_TOOL_NAME,
  description:
    "Send the visitor's unanswered question to the human support team by email, so the team can reply to the visitor directly. " +
    "Only call this after the visitor has typed BOTH their name and their email address in this conversation. " +
    "Never invent or guess either value.",
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "The visitor's name exactly as they typed it." },
      email: { type: "string", description: "The visitor's email address exactly as they typed it." },
      question: {
        type: "string",
        description: "The visitor's unanswered question, restated clearly in one or two sentences.",
      },
      conversation_summary: {
        type: "string",
        description: "A short paragraph summarising the conversation and what the visitor needs, for the support team.",
      },
    },
    required: ["name", "email", "question", "conversation_summary"],
    additionalProperties: false,
  },
};

export interface EscalationInput {
  name: string;
  email: string;
  question: string;
  summary: string;
}

const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]{2,}$/;

/** Removes CR/LF and other control characters (prevents header injection) and trims. */
const oneLine = (s: string, max: number) =>
  s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

export type ValidationFailure = "missing_details" | "invalid_name" | "invalid_email" | "email_not_from_visitor";
export type ValidationResult = { ok: true; value: EscalationInput } | { ok: false; reason: ValidationFailure };

const EMAIL_IN_TEXT_RE = /[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]{2,}/;

/** True once the visitor has typed something that looks like an email address. */
export function visitorHasGivenEmail(history: ChatTurn[]): boolean {
  return history.some((t) => t.role === "user" && EMAIL_IN_TEXT_RE.test(t.content));
}

/**
 * Validates the model's tool input. The email (and part of the name) must appear in something
 * the visitor typed, so the bot can never email an address or use a name it made up.
 */
export function validateEscalation(input: Record<string, unknown>, history: ChatTurn[]): ValidationResult {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const name = oneLine(str(input.name), 100);
  const email = oneLine(str(input.email), 254).toLowerCase();
  const question = str(input.question).trim().slice(0, 2000);
  const summary = str(input.conversation_summary).trim().slice(0, 2000);
  const visitorText = history
    .filter((t) => t.role === "user")
    .map((t) => t.content.toLowerCase())
    .join("\n");

  // The model jumped the gun: the visitor hasn't given an email address at all yet.
  if (!EMAIL_IN_TEXT_RE.test(visitorText)) return { ok: false, reason: "missing_details" };
  if (!EMAIL_RE.test(email)) return { ok: false, reason: "invalid_email" };
  if (!visitorText.includes(email)) return { ok: false, reason: "email_not_from_visitor" };
  const nameTyped = name
    .toLowerCase()
    .split(/\s+/)
    .some((part) => part.length >= 2 && visitorText.replace(email, " ").includes(part));
  if (!name || !nameTyped) return { ok: false, reason: "invalid_name" };

  return { ok: true, value: { name, email, question, summary } };
}

export function buildTranscript(history: ChatTurn[]): string {
  return history.map((t) => `${t.role === "user" ? "Visitor" : "Bot"}: ${t.content.trim()}`).join("\n\n");
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export interface EscalationEmail {
  subject: string;
  text: string;
  html: string;
  transcriptFilename: string;
  transcript: string;
}

export function buildEscalationEmail(
  value: EscalationInput,
  history: ChatTurn[],
  meta: { botName: string; pageUrl?: string; now?: Date },
): EscalationEmail {
  const now = meta.now ?? new Date();
  const timestamp = now.toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
  const transcript = buildTranscript(history);
  const pageUrl = meta.pageUrl ? oneLine(meta.pageUrl, 500) : "";

  const header =
    `Name: ${value.name}\n` +
    `Email: ${value.email}\n` +
    `Time: ${timestamp}\n` +
    (pageUrl ? `Page: ${pageUrl}\n` : "") +
    `Bot: ${meta.botName}`;

  const transcriptFile =
    `Chat transcript: ${meta.botName}\n${header}\n\n` + `${"=".repeat(60)}\n\n${transcript}\n`;

  const text =
    `${meta.botName} couldn't answer a visitor's question. Reply to this email to answer them directly.\n\n` +
    `${header}\n\n` +
    `QUESTION\n${value.question || "(not provided)"}\n\n` +
    `SUMMARY\n${value.summary || "(not provided)"}\n\n` +
    `FULL CHAT TRANSCRIPT\n${"-".repeat(60)}\n${transcript}\n${"-".repeat(60)}\n\n` +
    `(The transcript is also attached as a .txt file.)\n`;

  const rows = history
    .map((t) => {
      const who = t.role === "user" ? "Visitor" : "Bot";
      const bg = t.role === "user" ? "#eef4ff" : "#f5f5f5";
      return (
        `<tr><td style="padding:8px 10px;vertical-align:top;font-weight:600;white-space:nowrap;background:${bg}">${who}</td>` +
        `<td style="padding:8px 10px;background:${bg};white-space:pre-wrap">${escapeHtml(t.content.trim())}</td></tr>`
      );
    })
    .join("");

  const html =
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;max-width:680px">` +
    `<p>${escapeHtml(meta.botName)} couldn't answer a visitor's question. <strong>Reply to this email to answer them directly.</strong></p>` +
    `<table style="border-collapse:collapse;margin-bottom:16px">` +
    `<tr><td style="padding:2px 12px 2px 0;color:#666">Name</td><td>${escapeHtml(value.name)}</td></tr>` +
    `<tr><td style="padding:2px 12px 2px 0;color:#666">Email</td><td><a href="mailto:${escapeHtml(value.email)}">${escapeHtml(value.email)}</a></td></tr>` +
    `<tr><td style="padding:2px 12px 2px 0;color:#666">Time</td><td>${escapeHtml(timestamp)}</td></tr>` +
    (pageUrl ? `<tr><td style="padding:2px 12px 2px 0;color:#666">Page</td><td>${escapeHtml(pageUrl)}</td></tr>` : "") +
    `</table>` +
    `<h3 style="margin:16px 0 4px">Question</h3><p style="margin:0;white-space:pre-wrap">${escapeHtml(value.question || "(not provided)")}</p>` +
    `<h3 style="margin:16px 0 4px">Summary</h3><p style="margin:0;white-space:pre-wrap">${escapeHtml(value.summary || "(not provided)")}</p>` +
    `<h3 style="margin:20px 0 6px">Full chat transcript</h3>` +
    `<table style="border-collapse:separate;border-spacing:0 4px;width:100%">${rows}</table>` +
    `<p style="color:#888;font-size:12px">The transcript is also attached as a .txt file.</p>` +
    `</div>`;

  const datePart = now.toISOString().slice(0, 16).replace(/[:T]/g, "-");
  return {
    subject: `Support question from ${value.name}`,
    text,
    html,
    transcriptFilename: `chat-transcript-${datePart}.txt`,
    transcript: transcriptFile,
  };
}

export type EscalationOutcome = "sent" | ValidationFailure | "rate_limited" | "send_failed";

/**
 * SUPPORT_INBOX can list several addresses, comma-separated. Every one of them must also be
 * in the send_email binding's allowed_destination_addresses.
 */
export function supportInboxes(value: string | undefined): string[] {
  const seen = new Set<string>();
  for (const part of (value ?? "").split(",")) {
    const addr = part.trim().toLowerCase();
    if (addr) seen.add(addr);
  }
  return [...seen];
}

/** Validates and sends the escalation email. Never throws. */
export async function escalate(
  env: AppEnv,
  input: Record<string, unknown>,
  history: ChatTurn[],
  opts: { pageUrl?: string; clientKey: string },
): Promise<{ outcome: EscalationOutcome; name?: string; email?: string }> {
  const validation = validateEscalation(input, history);
  if (!validation.ok) return { outcome: validation.reason };
  const { value } = validation;

  const { success } = await env.ESCALATION_LIMITER.limit({ key: opts.clientKey });
  if (!success) return { outcome: "rate_limited" };

  const to = supportInboxes(env.SUPPORT_INBOX);
  if (to.length === 0) {
    console.error("escalation email failed: SUPPORT_INBOX is empty");
    return { outcome: "send_failed" };
  }

  const botName = env.BOT_NAME || "Support Assistant";
  const mail = buildEscalationEmail(value, history, { botName, pageUrl: opts.pageUrl });

  try {
    await env.EMAIL.send({
      from: { email: env.EMAIL_FROM, name: botName },
      to,
      replyTo: { email: value.email, name: value.name },
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      attachments: [
        {
          disposition: "attachment",
          filename: mail.transcriptFilename,
          type: "text/plain",
          content: mail.transcript,
        },
      ],
    });
    return { outcome: "sent", name: value.name, email: value.email };
  } catch (err) {
    const e = err as { code?: string; message?: string };
    console.error("escalation email failed", e.code ?? "", e.message ?? String(err));
    return { outcome: "send_failed" };
  }
}
