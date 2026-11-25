import { describe, expect, it } from "vitest";
import { buildEscalationEmail, escalate, supportInboxes, validateEscalation } from "../src/escalate";
import type { ChatTurn } from "../src/providers/types";
import { makeEnv } from "./helpers";

const history: ChatTurn[] = [
  { role: "user", content: "Can I change the colour of my order?" },
  { role: "assistant", content: "I can't answer that here, but our team can. What's your name and email?" },
  { role: "user", content: "Sam Jones, sam@example.org" },
];
const input = {
  name: "Sam Jones",
  email: "sam@example.org",
  question: "Can I change the colour of my order?",
  conversation_summary: "Visitor wants to change the colour of an existing order.",
};

describe("validateEscalation", () => {
  it("accepts a name and an email the visitor typed", () => {
    const r = validateEscalation(input, history);
    expect(r.ok).toBe(true);
  });

  it("rejects an email the visitor never typed (model made it up)", () => {
    const r = validateEscalation({ ...input, email: "someone@else.com" }, history);
    expect(r).toEqual({ ok: false, reason: "email_not_from_visitor" });
  });

  it("rejects malformed emails, empty names and names the visitor never typed", () => {
    expect(validateEscalation({ ...input, email: "sam@" }, history)).toMatchObject({ reason: "invalid_email" });
    expect(validateEscalation({ ...input, name: "  " }, history)).toMatchObject({ reason: "invalid_name" });
    expect(validateEscalation({ ...input, name: "John Doe" }, history)).toMatchObject({ reason: "invalid_name" });
  });

  it("reports missing details when the visitor hasn't given an email yet", () => {
    const early: ChatTurn[] = [{ role: "user", content: "Can I change my order colour?" }];
    expect(validateEscalation({ ...input, email: "john@example.com" }, early)).toEqual({
      ok: false,
      reason: "missing_details",
    });
  });

  it("strips newlines from the name (no header injection)", () => {
    const r = validateEscalation({ ...input, name: "Sam\r\nBcc: x@y.com" }, history);
    expect(r.ok && r.value.name).toBe("Sam Bcc: x@y.com");
  });
});

describe("buildEscalationEmail", () => {
  const ok = validateEscalation(input, history);
  if (!ok.ok) throw new Error("fixture invalid");
  const mail = buildEscalationEmail(ok.value, history, {
    botName: "Test Bot",
    pageUrl: "https://www.example.com/help",
    now: new Date("2026-11-11T12:30:00Z"),
  });

  it("includes the full transcript in the text and HTML bodies", () => {
    for (const turn of history) {
      expect(mail.text).toContain(turn.content);
      expect(mail.transcript).toContain(turn.content);
    }
    expect(mail.text).toContain("Visitor: Can I change the colour of my order?");
    expect(mail.text).toContain("Bot: I can't answer that here");
    expect(mail.html).toContain("Full chat transcript");
    expect(mail.html).toContain("I can&#39;t answer that here");
  });

  it("has the subject, page URL and a dated transcript filename", () => {
    expect(mail.subject).toBe("Support question from Sam Jones");
    expect(mail.text).toContain("Page: https://www.example.com/help");
    expect(mail.transcriptFilename).toBe("chat-transcript-2026-11-11-12-30.txt");
  });

  it("escapes HTML from visitor messages", () => {
    const evil: ChatTurn[] = [...history, { role: "user", content: "<script>alert(1)</script>" }];
    const m = buildEscalationEmail(ok.value, evil, { botName: "B" });
    expect(m.html).not.toContain("<script>");
    expect(m.html).toContain("&lt;script&gt;");
  });
});

describe("escalate", () => {
  it("sends to the support inbox with reply-to set to the visitor and the transcript attached", async () => {
    const { env, sent } = makeEnv();
    const r = await escalate(env, input, history, { clientKey: "1.2.3.4", pageUrl: "https://www.example.com/help" });
    expect(r.outcome).toBe("sent");
    expect(sent).toHaveLength(1);
    const msg = sent[0] as Record<string, any>;
    expect(msg.to).toEqual(["owner@gmail.com"]);
    expect(msg.from).toEqual({ email: "bot@example.com", name: "Test Bot" });
    expect(msg.replyTo).toEqual({ email: "sam@example.org", name: "Sam Jones" });
    expect(msg.attachments[0]).toMatchObject({ disposition: "attachment", type: "text/plain" });
    expect(msg.attachments[0].content).toContain("Visitor: Sam Jones, sam@example.org");
  });

  it("sends one email to every support inbox listed in SUPPORT_INBOX", async () => {
    const { env, sent } = makeEnv({ SUPPORT_INBOX: "streaming@example.com, Support@example.com,streaming@example.com" });
    const r = await escalate(env, input, history, { clientKey: "k" });
    expect(r.outcome).toBe("sent");
    expect(sent).toHaveLength(1);
    expect((sent[0] as Record<string, any>).to).toEqual(["streaming@example.com", "support@example.com"]);
  });

  it("fails safely when SUPPORT_INBOX is empty", async () => {
    const { env, sent } = makeEnv({ SUPPORT_INBOX: " , " });
    const r = await escalate(env, input, history, { clientKey: "k" });
    expect(r.outcome).toBe("send_failed");
    expect(sent).toHaveLength(0);
    expect(supportInboxes(undefined)).toEqual([]);
  });

  it("reports send failures without throwing", async () => {
    const { env } = makeEnv({
      EMAIL: { send: async () => { throw Object.assign(new Error("nope"), { code: "E_SENDER_NOT_VERIFIED" }); } },
    });
    const r = await escalate(env, input, history, { clientKey: "k" });
    expect(r.outcome).toBe("send_failed");
  });

  it("respects the escalation rate limit", async () => {
    const { env, sent } = makeEnv({ ESCALATION_LIMITER: { limit: async () => ({ success: false }) } });
    const r = await escalate(env, input, history, { clientKey: "k" });
    expect(r.outcome).toBe("rate_limited");
    expect(sent).toHaveLength(0);
  });
});
