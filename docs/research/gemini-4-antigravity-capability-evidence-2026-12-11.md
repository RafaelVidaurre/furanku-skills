# Gemini 4 (Antigravity) capability evidence

Research date: 2026-12-11.

## Scope and evidence rules

Record public capability evidence for Google's three active Gemini 4 models served through the Antigravity CLI (`antigravity` / `agy`) at high and extra-high efforts:

- `antigravity/gemini-4-carbon/high` (`gemini-4-carbon` does not publish an `xhigh` effort)
- `antigravity/gemini-4-neon/high`
- `antigravity/gemini-4-neon/xhigh`
- `antigravity/gemini-4-hydrogen/high`
- `antigravity/gemini-4-hydrogen/xhigh`

Gemini 4 Argon (`gemini-4-argon`) is deprecated and routes to `gemini-4-carbon`; it is omitted. Benchmark operators are the primary source for their own measurements. Google AI and Antigravity documentation are the primary sources for model IDs, modalities, thinking levels, and CLI launch behavior. A score enters a catalog cell only when the source names the exact model and effort (or, for Design Arena 3D's unlabelled rows, matches the model's documented API default effort). Nothing below is a local model evaluation or a measurement of Antigravity subscription burn.

## Model identity and interface

| Property | Gemini 4 Carbon | Gemini 4 Neon | Gemini 4 Hydrogen |
| --- | --- | --- | --- |
| Model ID | `gemini-4-carbon` | `gemini-4-neon` | `gemini-4-hydrogen` |
| Release | 2026-10-28 | 2026-11-18 | 2026-11-12 |
| Context window | 1,048,576 shared (input + thinking + output) | 1,048,576 shared | 1,048,576 shared |
| Modalities | Text, image, audio, video, documents | Text, image, audio, video, documents | Text, image, audio, video, documents |
| Efforts | `low`, `medium`, `high` | `low`, `medium`, `high`, `xhigh` | `low`, `medium`, `high`, `xhigh` |
| API default effort | `medium` | `high` | `high` |
| Standard API tariff (USD / 1M in / out) | $4.00 / $20.00 | $3.00 / $15.00 | $1.50 / $7.50 |

Sources: [Gemini API models](https://ai.google.dev/gemini-api/docs/models), [Gemini API thinking guide](https://ai.google.dev/gemini-api/docs/thinking), [Antigravity models](https://antigravity.google/docs/models), [Antigravity CLI reference](https://antigravity.google/docs/cli/reference), [Antigravity CLI effort command](https://antigravity.google/docs/cli/commands/effort), [Antigravity CLI best practices](https://antigravity.google/docs/cli/best-practices).

- **Antigravity CLI verification (`agy` v1.5.29, checked 2026-12-11).** `agy models` lists effort-suffixed aliases for Carbon (`low`, `medium`, `high`), Neon (`low`, `medium`, `high`, `xhigh`), and Hydrogen (`low`, `medium`, `high`, `xhigh`). Read-only headless checks (`agy -p "/effort" --model <model> --effort <effort> --output-format json`) confirmed that base model IDs pair directly with `--effort` for all five catalog tuples and that `gemini-4-carbon --effort xhigh` is rejected (`available: low, medium, high`).
- **Features.** Google AI documents native image and video input across all three models, and Antigravity CLI documents pasting screenshots and video recordings alongside media file reading. All five candidates carry `vision` and `video`.
- **Tariffs.** Standard API prices are recorded for context only; they are not benchmark task costs and not Antigravity subscription quota burden.

## Independent exact-effort measurements

### Artificial Analysis

Read 2026-12-11 from each card's embedded Next.js model payload (`self.__next_f.push(...)`). AA places each model's highest effort on the bare slug (`gemini-4-carbon`, `gemini-4-neon`, `gemini-4-hydrogen`) and lower efforts on suffixed slugs (`-high`).

| Tuple | Card | Intelligence Index v5.0.2 | Output tokens/s | TTFT (s) | AA-Briefcase v1.1 Elo | 95% CI |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| Carbon high | [gemini-4-carbon](https://artificialanalysis.ai/models/gemini-4-carbon) | 60.12675 | 80.28 | 68.2 | 1610.63 | 1600.75–1621.24 |
| Neon high | [gemini-4-neon-high](https://artificialanalysis.ai/models/gemini-4-neon-high) | 59.82096 | 110.92 | 26.3 | 1632.25 | 1622.57–1642.40 |
| Neon xhigh | [gemini-4-neon](https://artificialanalysis.ai/models/gemini-4-neon) | 61.54976 | 106.94 | 53.9 | 1694.81 | 1684.83–1706.43 |
| Hydrogen high | [gemini-4-hydrogen-high](https://artificialanalysis.ai/models/gemini-4-hydrogen-high) | 50.98910 | 181.13 | 16.5 | 1494.25 | 1484.83–1504.62 |
| Hydrogen xhigh | [gemini-4-hydrogen](https://artificialanalysis.ai/models/gemini-4-hydrogen) | 54.07074 | 184.99 | 40.3 | 1563.90 | 1554.20–1574.30 |

Release comparisons: [Carbon](https://artificialanalysis.ai/models/releases/gemini-4-carbon), [Neon](https://artificialanalysis.ai/models/releases/gemini-4-neon), [Hydrogen](https://artificialanalysis.ai/models/releases/gemini-4-hydrogen).

- **Index version v5.0.2.** AA's [intelligence methodology](https://artificialanalysis.ai/methodology/intelligence-benchmarking) now runs Intelligence Index **v5.0.2**, where Terminal-Bench 4.1 superseded Terminal-Bench 4.0 (used in v5.0.1). Under the catalog's scale rule, v5.0.2 cells carry scale `AA Intelligence Index v5.0.2` and are not directly comparable to older v5.0.1 or v4.3.2 cells.
- **AA-Briefcase v1.1.** Still v1.1 at 15% of the index; uses the catalog transform `(Elo - 500) / 2000`, with conservative = `(lower95ci - 500) / 2000 - 0.02` for Stirrup-to-launcher transfer.
- **Output speed.** Cards report `headline.outputSpeed` (5-day average end-to-end output speed including time to first token), matching Fable 5.2's statistic rather than older median-speed cells.

### CursorBench 4.1

Read 2026-12-11 from the [CursorBench table](https://cursor.com/evals) (86 rows, active version **CursorBench 4.1**). CursorBench 4.1 modified instruction-following problems and increased agent time compared to CursorBench 4.0, so these cells carry scale `CursorBench 4.1` rather than `CursorBench 4.0`.

| Tuple | Table rank | Resolved rate | USD / task | Tokens / task | Steps / task |
| --- | ---: | ---: | ---: | ---: | ---: |
| Neon xhigh | 1 | 65.4% | $10.67 | 136,273 | 73 |
| Neon high | 3 | 63.7% | $6.54 | 88,596 | 56 |
| Carbon high | 6 | 61.5% | $8.52 | 114,518 | 97 |
| Hydrogen xhigh | 7 | 61.4% | $8.09 | 205,981 | 113 |
| Hydrogen high | 15 | 57.3% | $4.57 | 113,807 | 77 |

CursorBench publishes no confidence interval and runs in Cursor's harness. Conservative applies the catalog's 0.03 harness-transfer reserve (`score - 0.03`, medium confidence). CursorBench USD/task stays in this note and does not populate the DeepSWE `task-cost` field.

### Design Arena 3D (`spatial-3d`)

Read 2026-12-11 from the [3D leaderboard](https://www.designarena.ai/leaderboard/3d-design) (`lastUpdateTime`: `2026-12-11T10:14:38Z`, 197 models). Design Arena does not label effort; per catalog convention, an unlabelled row can populate only the model's documented API default effort (`conservative = score - 0.05`, medium confidence).

| Model ID | Rank / N | Elo (btStdErr) | Battles | API default | Catalog treatment |
| --- | --- | ---: | ---: | --- | --- |
| `gemini-4-neon` | 3 / 197 | 1476 (14.25) | 862 | `high` | Populates `neon/high` (`0.9898` / `0.9398`); `neon/xhigh` stays unknown |
| `gemini-4-carbon` | 6 / 197 | 1456 (12.92) | 1,012 | `medium` | Does not establish `high`; `carbon/high` stays unknown |
| `gemini-4-hydrogen` | 16 / 197 | 1401 (13.00) | 912 | `high` | Populates `hydrogen/high` (`0.9235` / `0.8735`); `hydrogen/xhigh` stays unknown |

### Arena WebDev (`ui`)

On 2026-12-11, direct retrieval of [Arena WebDev](https://arena.ai/leaderboard/code/webdev) was gated by an anti-bot challenge, so exact board population size, rank spread, vote count, and voted-vs-AutoEval status could not be verified from the primary table. All five `ui` cells remain `unknown` until verified directly from the leaderboard.

### DeepSWE v1.1 (`task-cost`)

The [DeepSWE v1.1 artifact](https://deepswe.datacurve.ai/artifacts/v1.1/leaderboard-live.json) was last generated `2026-09-22T06:27:15Z` and contains no Gemini 4 rows. `task-cost` remains omitted/unknown for all five tuples.

## Mapping to the catalog

Transforms match the catalog's `methodology`:

- Reasoning: `index / 100`, `conservative = score - 0.02`, high confidence, scale `AA Intelligence Index v5.0.2`.
- Implementation: CursorBench 4.1 resolved fraction, `conservative = score - 0.03`, medium confidence, scale `CursorBench 4.1`.
- Agentic: `(Elo - 500) / 2000`, `conservative = (lower95ci - 500) / 2000 - 0.02`, medium confidence, scale `AA-Briefcase v1.1 Elo, mapped`.
- Spatial-3d (Neon high and Hydrogen high only): `1 - (rank - 1) / (N - 1)`, `conservative = score - 0.05`, medium confidence, scale `Design Arena 3D rank, percentile`.

| Dimension | Carbon high | Neon high | Neon xhigh | Hydrogen high | Hydrogen xhigh |
| --- | --- | --- | --- | --- | --- |
| reasoning (score / conservative) | 0.6013 / 0.5813 | 0.5982 / 0.5782 | 0.6155 / 0.5955 | 0.5099 / 0.4899 | 0.5407 / 0.5207 |
| implementation | 0.615 / 0.585 | 0.637 / 0.607 | 0.654 / 0.624 | 0.573 / 0.543 | 0.614 / 0.584 |
| agentic | 0.5553 / 0.5304 | 0.5661 / 0.5413 | 0.5974 / 0.5724 | 0.4971 / 0.4724 | 0.532 / 0.5071 |
| ui | unknown | unknown | unknown | unknown | unknown |
| spatial-3d | unknown | 0.9898 / 0.9398 | unknown | 0.9235 / 0.8735 | unknown |
| output tokens/s | 80.28 | 110.92 | 106.94 | 181.13 | 184.99 |

## Honest gaps

- **Scale separation.** Reasoning is on AA Intelligence Index v5.0.2 (distinct from older v5.0.1 and v4.3.2 cells) and implementation is on CursorBench 4.1 (distinct from CursorBench 4.0 and DeepSWE v1.1). Compare across versions with caution; the brief letters each scale separately.
- **Arena WebDev unverified.** All `ui` cells are unknown because the primary board could not be fetched without solving a bot challenge.
- **Design Arena effort inference.** Design Arena omits effort labels; Neon high and Hydrogen high rely on documented API defaults with a 0.05 deduction, while Carbon high (API default `medium`) and both `xhigh` tuples stay unknown.
- **Harness transfer.** CursorBench 4.1 runs in Cursor's harness and Briefcase runs in AA's Stirrup harness, neither in `agy`.
- **Quota attribution.** On `agy` 1.2.2+, CodexBar CLI usage falls back to `agy -p /usage --output-format json`, which reports live Gemini and Claude/GPT quota windows without an account email or plan identity.
