# Assistant disclosure

The business owner decides how the assistant introduces itself to customers. One rule is fixed and cannot be turned off.

## The fixed guardrail

When someone sincerely asks whether they are talking to a bot, an AI or a human, the assistant never claims to be human and never denies being an automated assistant. The owner picks what happens instead:

| Setting (`identityQuestion`) | What the customer gets |
| --- | --- |
| `answer_honestly` (default) | The assistant says it is an automated assistant answering for the business, and offers a person if they want one |
| `handoff_to_human` | The chat switches to human mode and nobody gets an automatic reply until a team member answers |

Two checks enforce this in code, whatever the prompt says:

- `isIdentityQuestion` in `src/ai/disclosure-policy.ts` recognizes the question in Arabic and English. With `handoff_to_human` the chat is handed over before the model runs. The dignity guardian no longer counts these questions as attacks.
- `claimsToBeHuman` checks every generated reply. A reply that claims to be human is turned into a draft for the owner to review and is never sent on its own.

## The introduction (`mode`)

| Setting | Behavior |
| --- | --- |
| `off` (default) | No automatic introduction. The guardrail above still applies |
| `first_message` | The introduction is sent as its own bubble before the first reply in a chat |
| `always_signature` | The introduction is added at the end of every reply |

`text` is the owner's introduction, up to 500 characters. When it is empty, a short default is used in the assistant's language (English for `en`, Arabic otherwise).

The settings live under `persona.disclosure` and are edited in **Settings > AI assistant > Assistant disclosure**, through `PUT /api/persona`, or with the `whatsapp_update_persona_settings` MCP tool.

## Local law

Rules on telling people they are talking to an automated system differ by country and by use, for example sales conversations. This project does not decide which setting is required where you operate. The person who deploys it is responsible for choosing the setting that fits their business and market.
