# Knowledge files

The bot answers **only** from Markdown files you put in these two folders. They aren't in the repository (they're git-ignored), so create your own:

| Folder | What goes in it |
|---|---|
| `content/faqs/` | Your FAQs: one `## Question` heading per FAQ, with the answer underneath. Use as many `.md` files as you like. |
| `content/context/` | Background the bot should know: about the business, policies, tone of voice, and things it must never promise or ask for. |

`scripts/build-knowledge.mjs` compiles every `.md` file in those two folders into `src/generated/knowledge.ts`, which is placed in the system prompt. It runs automatically before `npm run dev`, `npm run deploy`, `npm test` and `npm run typecheck`, or on its own with:

```bash
npm run build:kb
```

It prints how many documents it found and roughly how many tokens they use, and warns if the total is too big for the free Workers AI model. This file (`content/README.md`) is not included.

## Example

`content/faqs/faq.md`:

```markdown
## How much does a ticket cost?
£10 including VAT. Pay by card or Apple Pay at checkout.

## Can I get a refund?
Tickets are non-refundable unless the event is cancelled. The team looks at each request individually, so offer to pass it on.
```

`content/context/about.md`:

```markdown
# About
Example Events Ltd runs online screenings at www.example.com.

# Tone
Friendly, concise, British English.

# Never
- Promise refunds or discounts: pass those requests to the team.
- Ask for card details or passwords.
```

## Tips

- Every token here is sent with every reply, so keep it short: one fact per line, no repetition.
- HTML comments (`<!-- … -->`) are stripped, so use them for notes to yourself.
- Write rules the bot must always follow as plain instructions (e.g. "Always give all three points in every refund answer").
