# GPT-6.3 Astra capability evidence

Research date: 2026-12-11.

## Scope and evidence rules

Record launch-day official specifications and independent benchmark status for OpenAI's **GPT-6.3 Astra** (`gpt-6.3-astra`) on the `codex` harness at `medium`, `high`, `xhigh`, and `max` efforts:

- `codex/gpt-6.3-astra/medium`
- `codex/gpt-6.3-astra/high`
- `codex/gpt-6.3-astra/xhigh`
- `codex/gpt-6.3-astra/max`

Benchmark operators are the primary source for their own measurements; OpenAI is the primary source for interface facts. Under the catalog boundary, vendor launch announcements do not populate independent benchmark cells, and predecessor scores (`gpt-6.2-astra` or `gpt-6-astra`) are never carried over. Unsupported dimensions stay `unknown` until independent operators publish exact-effort rows.

## Model identity and interface

| Property | GPT-6.3 Astra |
| --- | --- |
| Model ID | `gpt-6.3-astra` |
| Release | 2026-12-11 |
| API context / max input / max output | 1,050,000 / 922,000 / 128,000 tokens |
| Default context in Codex | 272,000 tokens |
| API input modalities | Text, image, audio; video understanding via the `video_read` tool in the Responses API |
| Output modalities | Text |
| Fixed reasoning efforts | `low`, `medium`, `high`, `xhigh`, `max` (omit effort for Persistent mode) |
| Codex CLI invocation | `codex -m gpt-6.3-astra` with `-c model_reasoning_effort=<effort>` |
| Knowledge cutoff | May 18, 2026 |
| Standard API tariff (≤272K input, USD / 1M) | $8.00 input, $0.40 cached input, $10.00 30m cache write, $40.00 output |
| Long-context API tariff (>272K input, USD / 1M) | $16.00 input, $0.80 cached input, $20.00 30m cache write, $60.00 output |

Sources: [GPT-6.3 Astra model page](https://developers.openai.com/api/docs/models/gpt-6.3-astra), [Codex models](https://developers.openai.com/codex/models), [What's new: GPT-6.3 Astra](https://learn.chatgpt.com/docs/whats-new/gpt-63-astra), [Video understanding tool](https://developers.openai.com/api/docs/guides/tools-video-understanding).

- **Codex availability.** Official Codex documentation explicitly lists `gpt-6.3-astra` for Codex App and CLI (`codex -m gpt-6.3-astra`), noting account/plan rollout availability ("If GPT-6.3 Astra appears in the list..."). Persistent mode is documented for the Responses API (beta, up to 24 hours) and the ChatGPT/Codex desktop app when effort is omitted; fixed catalog tuples continue to pass explicit reasoning efforts.
- **Features.** `vision` is confirmed in both the API spec (`image_input`) and Codex CLI (`--image`). Although `gpt-6.3-astra` introduces native audio input and Responses API `video_read` video understanding, direct video input in Codex CLI was not verified on local `codex-cli 0.177.1`, so catalog `features` carries `["vision"]` until Codex CLI video support is confirmed.
- **Tariffs.** Standard API prices match GPT-6.2 Astra ($8 / $40 per 1M tokens) with Batch at 0.5× and Fast mode at 2×. API tariffs do not measure Codex subscription quota consumption.

## Independent benchmark measurements (updated 2026-12-12)

### Artificial Analysis

Published overnight and read directly on 2026-12-12 from each card's embedded Next.js model payload and [release comparison](https://artificialanalysis.ai/models/releases/gpt-6-3-astra). AA puts `max` on the bare slug `gpt-6-3-astra`.

| Effort | Card | Intelligence Index v5.0.2 | Reasoning score / conservative | AA-Briefcase v1.1 Elo [95% CI] | Agentic score / conservative | Output tok/s (TTFT) |
| --- | --- | ---: | --- | --- | --- | ---: |
| `medium` | [gpt-6-3-astra-medium](https://artificialanalysis.ai/models/gpt-6-3-astra-medium) | 57.24151 | 0.5724 / 0.5524 | 1488.99 [1478.95–1499.03] | 0.4945 / 0.4695 | 58.95 (2.8s) |
| `high` | [gpt-6-3-astra-high](https://artificialanalysis.ai/models/gpt-6-3-astra-high) | 61.05197 | 0.6105 / 0.5905 | 1646.00 [1635.85–1656.15] | 0.573 / 0.5479 | 56.89 (7.0s) |
| `xhigh` | [gpt-6-3-astra-xhigh](https://artificialanalysis.ai/models/gpt-6-3-astra-xhigh) | 62.16555 | 0.6217 / 0.6017 | 1690.92 [1680.46–1701.39] | 0.5955 / 0.5702 | 60.39 (15.9s) |
| `max` | [gpt-6-3-astra](https://artificialanalysis.ai/models/gpt-6-3-astra) | 64.03014 | 0.6403 / 0.6203 | 1752.63 [1741.06–1764.82] | 0.6263 / 0.6005 | 59.70 (93.8s) |

Context from [AA Coding Agents](https://artificialanalysis.ai/agents/coding-agents) (kept separate from the CursorBench/DeepSWE implementation cell): Codex + GPT-6.3 Astra scores **53.58** at `high` ($2.15/task, 631s), **53.62** at `xhigh` ($3.35/task, 862s), and **55.29** at `max` ($6.20/task, 1,360s).

### Remaining unpopulated dimensions (checked 2026-12-12)

- **CursorBench 4.1 (implementation):** [CursorBench 4.1](https://cursor.com/evals) has no GPT-6.3 Astra rows yet (latest Astra listed is `GPT-6.2 Astra`). Keep `implementation` unknown.
- **DeepSWE v1.1 (implementation / task-cost):** The [live artifact](https://deepswe.datacurve.ai/artifacts/v1.1/leaderboard-live.json) remains dated `2026-09-22` with no GPT-6.3 Astra rows. Keep `task-cost` omitted/unknown.
- **Arena WebDev (ui):** Direct retrieval of [Arena WebDev](https://arena.ai/leaderboard/code/webdev) was gated by an anti-bot challenge; no verified GPT-6.3 Astra row exists. Keep `ui` unknown.
- **Design Arena 3D (spatial-3d):** Neither the [registry](https://www.designarena.ai/api/registry) nor the [3D leaderboard](https://www.designarena.ai/leaderboard/3d-design) lists `gpt-6.3-astra` yet (latest Astra entries are `gpt-6.2-astra` and `gpt-6.2-astra-max`). Keep `spatial-3d` unknown.

## Catalog mapping and honest gaps

- Added four Codex tuples: `codex/gpt-6.3-astra/{medium,high,xhigh,max}`, `features: ["vision"]`, populated with `AA Intelligence Index v5.0.2`, `AA-Briefcase v1.1 Elo, mapped`, and headline `output_tokens_per_second` on 2026-12-12; `implementation`, `ui`, `spatial-3d`, and `task-cost` remain `unknown`.
- No existing catalog candidate (`codex/gpt-6-astra/high`, `claudex/gpt-6-astra/high`) is removed or altered.
- Re-check CursorBench 4.1, Arena WebDev, and Design Arena 3D once those boards publish GPT-6.3 Astra rows.
