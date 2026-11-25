# AI Support Bot

A support chatbot for your website that runs on **Cloudflare Workers**.

- Answers visitors' questions from **FAQs and context files you write** (`content/`).
- Uses **Claude Haiku 5.5** (via Cloudflare AI Gateway) **or** a **free Cloudflare Workers AI model**. One setting switches between them.
- When it can't answer, it asks for the visitor's **name and email**, then **emails your Gmail** with their question and the **full chat transcript**: in the email body and as a `.txt` attachment. Hit **Reply** in Gmail to answer the visitor directly.
- Adds a **chat bubble** to any website with one line of HTML.

```
Your website ── chat bubble (widget.js) ──► Worker /api/chat ──► Claude Haiku 5.5 or Workers AI
                                                   └──► Cloudflare Email Sending ──► your Gmail
```

---

## 1. Add your FAQs and context

The knowledge files aren't included in this repository: you write your own. Create Markdown files in:

| Folder | What goes in it |
|---|---|
| `content/faqs/` | Your FAQs. Use one `## Question` heading per FAQ with the answer underneath. Use as many files as you like. |
| `content/context/` | Background the bot should know: about the business, policies, tone of voice, things it must never promise. |

[`content/README.md`](content/README.md) has a worked example and writing tips. `scripts/build-knowledge.mjs` compiles these files into the Worker; it runs automatically before `npm run dev`, `npm run deploy` and `npm test`, or on its own with `npm run build:kb`. Your files are git-ignored, so they stay private.

The bot answers **only** from these files. If a question isn't covered, it hands it to your team by email instead of guessing.

## 2. Choose the model (the switch)

The default is the **free Workers AI model**, for testing and before launch. Switch to **Claude** for the premiere and access period, when answers need to be most reliable.

```jsonc
// wrangler.jsonc
"MODEL_PROVIDER": "workers-ai",   // free Cloudflare model (Gemma 4 26B), 10,000 free "neurons"/day (~430 replies, ~100 chats)
"MODEL_PROVIDER": "claude",       // Claude Haiku 5.5: best answers, paid (fractions of a cent per chat)
```

**Launch plan**

| When | Model | Command |
|---|---|---|
| Now until launch | Free Workers AI | `npm run deploy` (the default) |
| A day or two before 7pm GMT Thu 3 Dec, until access ends 11:59pm GMT Thu 10 Dec | Claude | `npm run deploy -- --var MODEL_PROVIDER:claude` |
| From Fri 11 Dec | Back to free | `npm run deploy` |

Before switching to Claude, make sure your Anthropic account has credit (console.anthropic.com → **Plans & Billing**; turn on auto-reload) and that the `ANTHROPIC_API_KEY` secret is set. Test locally first with the `support-bot-claude` preview (port 8788).

On the free Workers plan, once the day's 10,000 neurons are used up the bot shows an error until the allowance resets. On Workers Paid ($5/month), extra use is billed instead.

| | Claude Haiku 5.5 | Workers AI (free) |
|---|---|---|
| Answer quality | Best | Good |
| Cost | Paid, about $0.10 per million input tokens. FAQs are prompt-cached so repeats are cheaper | Free tier, then pay-as-you-go |
| How much FAQ text | Very large (1M-token context) | About 14,000 tokens (~50 pages). The build warns if you go over |
| Needs | Anthropic API key | Nothing extra |

## 3. One-time Cloudflare setup

You need a Cloudflare account and a domain on Cloudflare (used as the email *sender*).

1. **Install and log in**
   ```bash
   npm install
   npx wrangler login
   ```
2. **Turn on Email Sending for your domain**
   ```bash
   npx wrangler email sending enable yourdomain.com
   ```
3. **AI Gateway token.** You don't need to create a gateway. The config uses the gateway ID `default`, which Cloudflare creates automatically on the first request. Create a token in the dashboard under **AI → AI Gateway → Settings → Create authentication token**, and copy it exactly (it starts with `cfut_`).
4. **Get an Anthropic API key** (only for `MODEL_PROVIDER: "claude"`) from <https://console.anthropic.com>.
   - **With your own key:** you pay Anthropic directly, and **no AI Gateway credits are needed**.
   - **Without a key:** AI Gateway bills Claude through its own prepaid credits ("Unified Billing", plus a 5% fee). Requests fail with *"Insufficient unified billing credits"* until you load credits.
   - **Tip:** in the gateway settings, turn on **Require provider credentials** so it never silently falls back to credits.
5. **Fill in `wrangler.jsonc`.** Replace every `YOUR_…` placeholder:
   - `CF_ACCOUNT_ID`: your account ID, shown by `npx wrangler whoami`
   - `AI_GATEWAY_ID`: leave as `default`, or use the name of a gateway you created yourself
   - `EMAIL_FROM`: e.g. `support-bot@yourdomain.com` (must be on the domain from step 2)
   - `SUPPORT_INBOX`: the inbox(es) that receive escalations, comma-separated for more than one (e.g. `streaming@example.com,support@example.com`). Add **every** address to `send_email → allowed_destination_addresses` too
   - `PUBLIC_SUPPORT_EMAIL`: the address visitors see if the chat has a problem
   - `ALLOWED_ORIGINS`: your website(s), e.g. `https://www.example.com,https://example.com`
   - `BOT_NAME`: what the bot calls itself
6. **Add secrets**
   ```bash
   npx wrangler secret put ANTHROPIC_API_KEY
   ```
   ```bash
   npx wrangler secret put CF_AIG_TOKEN
   ```
7. **Deploy**
   ```bash
   npm run deploy
   ```
   Wrangler prints your Worker URL, e.g. `https://ai-support-bot.<you>.workers.dev`. Open it to see the demo page.

## 4. Add the chat bubble to your website

Paste this before `</body>` on every page where you want the bot:

```html
<script src="https://ai-support-bot.streaming-82e.workers.dev/widget.js" defer
        data-title="Support"
        data-color="#2563eb"
        data-greeting="Hi! How can I help?"
        data-support-email="support@ripplastudios.com"></script>
```

`data-support-email` is shown whenever the chat has a problem, even if the bot can't be reached at all, so visitors always have a way to contact you. Keep it the same as `PUBLIC_SUPPORT_EMAIL` in `wrangler.jsonc`, which the bot adds to its own error messages (failed sends, rate limits, server errors).

Optional attributes: `data-position="left"`, and `data-api="https://…"` if the API lives at a different URL from the script.
Remember to add your site to `ALLOWED_ORIGINS`.

---

## Local development

```bash
cp .dev.vars.example .dev.vars   # add your keys
```
```bash
npm run dev                       # http://localhost:8787 → demo page
```

- **Email is sent for real in local dev**, because the `send_email` binding has `"remote": true`. Test escalations arrive in `SUPPORT_INBOX`. Remove `"remote": true` to simulate instead: the terminal then prints each email and saves it under `.wrangler/tmp/email/`.
- **The sender (`EMAIL_FROM`) must be on a domain with Email Sending enabled.** Check with `npx wrangler email sending list`. Sending from any other domain fails, and the bot tells the visitor it couldn't pass the message on.
- **Workers AI always runs on Cloudflare**, even in dev, so it uses your free daily allowance.
- When `CF_ACCOUNT_ID` is still a placeholder, Claude requests go directly to Anthropic instead of through AI Gateway.

```bash
npm test            # unit tests (no network)
```
```bash
npm run typecheck
```
```bash
npm run types       # regenerate worker-configuration.d.ts after editing wrangler.jsonc
```

## How escalation works

1. The visitor asks something the FAQs don't cover, or asks for a human.
2. The bot says the team can help and asks for their **name and email**.
3. Once both are given, the model calls the `escalate_to_human` tool. The Worker then:
   - checks the email is well-formed **and was actually typed by the visitor**, so the model can't invent one,
   - checks the name appears in what the visitor typed,
   - applies a rate limit (3 escalations per minute per visitor IP),
   - sends one email to every address in `SUPPORT_INBOX` with **Reply-To set to the visitor**, the question, a summary, the page URL, the **full transcript** in the body, and `chat-transcript-<date>.txt` attached.
4. The bot confirms to the visitor. The tool is then disabled for the rest of that conversation, so the same chat never sends two emails.

## Safety and limits

- Rate limit: 20 chat requests per minute per IP (`CHAT_LIMITER`). This is approximate, per Cloudflare location.
- Up to 40 messages per conversation, and 4,000 characters per visitor message.
- Only sites in `ALLOWED_ORIGINS` (plus the Worker's own URL) can call the API from a browser.
- The email binding can only send to your support inbox (`allowed_destination_addresses`).
- Visitor text is HTML-escaped in the widget and the email, and newlines are stripped from names (no header injection).

## Project layout

```
content/            your FAQs and context (Markdown, git-ignored; see content/README.md)
scripts/            build-knowledge.mjs: compiles content/ into the Worker
src/index.ts        HTTP router, CORS, rate limiting
src/chat.ts         request validation, model switch, escalation handling
src/prompt.ts       system prompt
src/escalate.ts     escalation tool, validation, email + transcript
src/providers/      claude.ts (Anthropic SDK via AI Gateway), workersAi.ts (env.AI)
public/widget.js    embeddable chat bubble
public/demo.html    demo/test page
test/               vitest unit tests
```
