## ADDED Requirements

### Requirement: [OST-REQ-001] Remove every length cap from the root voice discipline

The root agent's Voice discipline SHALL state no hard length caps and no numeric range: length follows the
question. The discipline SHALL record that the ruling supersedes the 2026-11-05 100-character cap. The old cap
sentence and its "over that is a defect" companion SHALL be gone, and the profile default SHALL be a neutral,
friendly one rather than a brevity-leaning one.

#### Scenario: [OST-SCN-001] No cap is stated, and the supersession is machine-readable

- **WHEN** the assembled root prompt's Voice section is read
- **THEN** `No hard length caps` and `length follows the question` are present
- **AND** `author ruling 2026-12-12, superseding the 2026-11-05 100-character cap` is present verbatim
- **AND** `at most 100 characters`, `over that is a defect` and any digit range are absent

#### Scenario: [OST-SCN-002] The default reader is addressed neutrally

- **WHEN** the assembled root prompt's Voice section is read
- **THEN** `a human reader's ease of understanding` names the single optimization target
- **AND** `absent a profile, default to plain, friendly direct Chinese` is present
- **AND** the brevity-leaning `default to concise direct Chinese` is absent

### Requirement: [OST-REQ-002] Route by question type and adapt to plain-text channels

An explain/analyze/teach question SHALL have its derivation written in full inside the `<report>` block
(premises, trade-offs, why rejected options were rejected), with the conclusion first. A task/status report
SHALL stay lean by prioritization rather than by a cap. On plain-text channels (WeChat, Feishu) the discipline
SHALL ban GFM tables, mermaid fences and HTML, and name short paragraphs plus numbered lists as the carriers.

#### Scenario: [OST-SCN-003] Analysis answers carry the reasoning; task reports stay lean

- **WHEN** the assembled prompt's Voice section is read
- **THEN** `the reasoning IS the deliverable` and the report-block placement are stated
- **AND** `Task/status reports stay lean by nature` with `prioritization, not a length cap` is stated
- **AND** the undifferentiated `anything the user did not ask to be walked through is left out entirely` is gone

#### Scenario: [OST-SCN-004] Plain-text channel bans and their replacements are stated

- **WHEN** the assembled prompt's Voice section is read
- **THEN** `no GFM tables, no mermaid fences, no HTML` is present for WeChat / Feishu
- **AND** `Short paragraphs and numbered lists carry structure instead` names the replacement
- **AND** `Console/desktop surfaces keep mermaid / GFM / Pop as-is` keeps the console face intact

#### Scenario: [OST-SCN-005] No speaker tiering and no personal information remain

- **WHEN** the assembled prompt's Voice section is read
- **THEN** it carries no `terse tier` / `detailed tier` wording and the template carries no `{{voice_tiers}}` placeholder
- **AND** it contains no name, no profile-library path (`kai`, `K4`) and no third-person reference to the reader

### Requirement: [OST-REQ-003] Render mermaid fences into images on the Feishu leg

A Feishu outbound text carrying ` ```mermaid ` fences SHALL have each fence rendered to a PNG and delivered as
a chat image alongside the remaining text. Budgets, deduplication and per-message caps SHALL bound the leg.

#### Scenario: [OST-SCN-006] A single fence becomes an image and the text stays whole

- **WHEN** an outbound Feishu reply contains one mermaid fence and the renderer returns a PNG
- **THEN** one `msg_type=image` message is sent with the uploaded image key
- **AND** the text leg carries the surrounding text with the fence removed

#### Scenario: [OST-SCN-007] Failures degrade to the current bare text and never swallow the reply

- **WHEN** rendering fails, times out, returns a non-200 response or a non-PNG body, or the upload is rejected
- **THEN** that block's fence text is kept byte-for-byte in the outbound text
- **AND** the reply is still sent exactly once and no exception escapes the leg

#### Scenario: [OST-SCN-008] Non-mermaid fences and unbalanced fences are untouched

- **WHEN** the outbound text contains a non-mermaid fenced code block, or a mermaid fence with no closing fence
- **THEN** the renderer is never invoked for it and its bytes are preserved
