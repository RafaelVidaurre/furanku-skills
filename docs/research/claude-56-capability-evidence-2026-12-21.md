# Claude Opus 5.6 and Sonnet 5.6 capability evidence

Research date: 2026-12-21 (release day).

## Scope and evidence rules

Record official interface facts and independent exact-effort measurements for
`claude-opus-5-6` and `claude-sonnet-5-6`. The catalog's `methodology` block
determines the mappings. Benchmark operators are the primary source for their
own measurements and Anthropic for interface facts. No 5.5 value and no other
effort's value is carried to a 5.6 cell. Nothing here is a local evaluation or
a measurement of subscription quota.

## Model identity and interface

| Property | Opus 5.6 | Sonnet 5.6 |
| --- | --- | --- |
| Claude API ID | `claude-opus-5-6` | `claude-sonnet-5-6` |
| Release | 2026-12-21 | 2026-12-21 |
| Context / maximum output | 1,000,000 / 128,000 tokens | 1,000,000 / 128,000 tokens |
| Modalities | Text and images in; text out | Text and images in; text out |
| Thinking | Adaptive, always on | Adaptive, always on |
| Efforts | `low`, `medium`, `high`, `xhigh`, `max` | `low`, `medium`, `high`, `xhigh`, `max` |
| Default effort (API and Claude Code) | `medium` | `medium` |
| Minimum Claude Code version | v2.1.354 | v2.1.354 |
| Reliable knowledge cutoff | October 2026 | October 2026 |
| Input / output, USD per MTok | 4 / 20 | 2 / 10 |
| Cache write 5m / 1h / read | 5 / 8 / 0.20 | 2.50 / 4 / 0.10 |

Sources: [Opus overview](https://platform.claude.com/docs/en/models/opus-5-6/overview),
[Sonnet overview](https://platform.claude.com/docs/en/models/sonnet-5-6/overview),
[effort guide](https://platform.claude.com/docs/en/build-with-claude/effort),
[pricing](https://platform.claude.com/docs/en/about-claude/pricing),
[Claude Code model configuration](https://code.claude.com/docs/en/model-config).

- **Aliases.** From Claude Code v2.1.354, `opus` and `sonnet` resolve to 5.6 on
  the Anthropic API. Fast mode, organization restrictions and some gateways or
  regions can still yield 5.5, so the catalog launches full IDs.
- **Launch verified.** Claude Code 2.1.354 served both full IDs at `high`; its
  usage report named the requested model.
- **Data retention.** Opus 5.6 requires 30-day retention unless the organization
  is eligible for zero data retention. The 5.5 candidates stay in the catalog.
- **Effort.** Anthropic recommends starting at `medium` for both and retesting:
  levels are recalibrated from 5.5. It warns that Sonnet's `max` "can use many
  more tokens for no gain" and that `low` checks its work less.
- **Other harnesses.** `cursor-agent --list-models` lists both models at all five
  efforts. `agy models` lists only the 5.5 pair. The catalog adds Opus 5.6 on
  `cursor`, where it already carried Opus 5.5.

## Independent measurements

Artificial Analysis publishes one page per release
([Opus](https://artificialanalysis.ai/models/claude-opus-5-6),
[Sonnet](https://artificialanalysis.ai/models/claude-sonnet-5-6)); the values
come from the per-effort records in its embedded payload, each labeled "Default
Fallback". [CursorBench 4.1](https://cursor.com/evals) supplies the coding rows.

| Model | Effort | AA Index v5.1 | Reasoning score / conservative | Briefcase v1.1 Elo | 95% lower | Agentic score / conservative | CursorBench 4.1 | USD/task |
| --- | --- | ---: | --- | ---: | ---: | --- | ---: | ---: |
| Opus 5.6 | low | 58.70713 | 0.5871 / 0.5671 | 1615.60 | 1605.71 | 0.5578 / 0.5329 | 58.9% | 2.27 |
| Opus 5.6 | medium | 58.91237 | 0.5891 / 0.5691 | 1646.68 | 1636.86 | 0.5733 / 0.5484 | 58.6% | 2.56 |
| Opus 5.6 | high | 61.20179 | 0.6120 / 0.5920 | 1678.34 | 1668.05 | 0.5892 / 0.5640 | 61.0% | 3.25 |
| Opus 5.6 | xhigh | 61.98531 | 0.6199 / 0.5999 | 1701.67 | 1690.78 | 0.6008 / 0.5754 | 60.9% | 4.62 |
| Opus 5.6 | max | 64.82208 | 0.6482 / 0.6282 | 1758.19 | 1746.95 | 0.6291 / 0.6035 | 63.9% | 15.62 |
| Sonnet 5.6 | low | 45.92352 | 0.4592 / 0.4392 | 1427.58 | 1418.14 | 0.4638 / 0.4391 | 48.5% | 0.72 |
| Sonnet 5.6 | medium | 49.06574 | 0.4907 / 0.4707 | 1496.41 | 1486.99 | 0.4982 / 0.4735 | 51.1% | 0.92 |
| Sonnet 5.6 | high | 54.24982 | 0.5425 / 0.5225 | 1605.08 | 1595.12 | 0.5525 / 0.5276 | 53.7% | 1.57 |
| Sonnet 5.6 | xhigh | 57.39805 | 0.5740 / 0.5540 | 1665.78 | 1655.52 | 0.5829 / 0.5578 | 57.0% | 2.57 |
| Sonnet 5.6 | max | 59.14000 | 0.5914 / 0.5714 | 1732.26 | 1721.14 | 0.6161 / 0.5906 | 58.9% | 6.24 |

- **Index v5.1 is a new scale.** It replaces CritPt v2 with FrontierPhysics and
  updates AutomationBench-AA and GDP.pdf. Older catalog cells on v5.0.x or v4.3.2
  are not comparable with these.
- **CursorBench 4.1 peers.** On the same board that day: GPT-6.3 Astra high 62.1%,
  Gemini 4 Neon high 63.7%, Opus 5.5 high 54.5%, Sonnet 5.5 high 43.8%. The
  catalog's 5.5 cells are still on CursorBench 4.0, and its GPT-6.3 Astra
  implementation cells are still unknown.
- **CursorBench task costs** stay in this note: the catalog's task cost requires
  DeepSWE.

## Gaps on the research date

- **Output speed:** no exact-effort value could be attributed to either model in
  Artificial Analysis's payload, so `economics` is omitted.
- **UI:** Arena WebDev (175 models) has no 5.6 row.
- **3D:** Design Arena's board (180 models, updated 20:05 UTC) shows no 5.6 row
  among those rendered; most rows were not rendered.
- **DeepSWE:** no 5.6 row.
- **Cursor harness tuples:** launch support only; every dimension is unknown.
