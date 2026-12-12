## ADDED Requirements

### Requirement: [OST-REQ-001] Tier the root agent's voice by the person reading

The root agent's Voice discipline SHALL carry two tiers assembled from one shared source: a terse tier for the
author himself (the `kai` profile's dimension `K4` hit — at most 100 characters, over that is a defect) and a
detailed tier for every other reader (an external friend on WeChat or Feishu, a guest, a user with no profile —
no 100-character cap, conclusion first, 200-500 characters, a full analysis allowed). The 100-character cap
SHALL NOT bind the detailed tier.

#### Scenario: [OST-SCN-001] Both tiers reach the assembled root prompt

- **WHEN** the root agent entry's system prompt is read through the assembly path
- **THEN** the terse tier copy (100-character cap and the defect wording) is present exactly once
- **AND** the detailed tier copy (no 100-character cap, 200-500 characters, full analysis) is present
- **AND** the speaker discriminator sentence naming the `kai` profile and dimension `K4` is present

#### Scenario: [OST-SCN-002] The tier text has one source and is assembled, never inlined

- **WHEN** the prompt catalog's Nebula template is read directly
- **THEN** it carries the `{{voice_tiers}}` placeholder and none of the detailed tier copy
- **AND** the assembled prompt carries the shared tier block verbatim and no leftover placeholder

### Requirement: [OST-REQ-002] Route by question type and adapt to plain-text channels

An explanation, analysis or teaching question SHALL have its derivation written out in full inside the
`<report>` block, conclusion first; a task report SHALL keep the terse shape with its process folded away. On
plain-text channels (WeChat, Feishu) the detailed tier SHALL NOT use GFM tables or mermaid fences and SHALL
use short paragraphs and a numbered list instead.

#### Scenario: [OST-SCN-003] Question-type routing and channel adaptation are stated

- **WHEN** the assembled prompt's Voice section is read
- **THEN** the question-type routing sentence (derivation inside the report block, task report stays terse) is present
- **AND** the plain-text channel sentence naming the GFM table and mermaid fence ban is present
- **AND** short paragraphs and a numbered list are named as the replacement forms

#### Scenario: [OST-SCN-004] The red lines stay untouched

- **WHEN** the tier change lands
- **THEN** the paired `<report>...</report>` discipline and "zero blocks is allowed" are still stated
- **AND** the block gate and its "no blocks means no full-text fallback" rule are unchanged in behavior

### Requirement: [OST-REQ-003] Render mermaid fences into images on the Feishu leg

A Feishu outbound text carrying ` ```mermaid ` fences SHALL have each fence rendered to a PNG and delivered as
a chat image alongside the remaining text. Budgets, deduplication and per-message caps SHALL bound the leg.

#### Scenario: [OST-SCN-005] A single fence becomes an image and the text stays whole

- **WHEN** an outbound Feishu reply contains one mermaid fence and the renderer returns a PNG
- **THEN** one `msg_type=image` message is sent with the uploaded image key
- **AND** the text leg carries the surrounding text with the fence removed

#### Scenario: [OST-SCN-006] Failures degrade to the current bare text and never swallow the reply

- **WHEN** rendering fails, times out, returns a non-200 response or a non-PNG body, or the upload is rejected
- **THEN** that block's fence text is kept byte-for-byte in the outbound text
- **AND** the reply is still sent exactly once and no exception escapes the leg

#### Scenario: [OST-SCN-007] Non-mermaid fences and unbalanced fences are untouched

- **WHEN** the outbound text contains a non-mermaid fenced code block, or a mermaid fence with no closing fence
- **THEN** the renderer is never invoked for it and its bytes are preserved
