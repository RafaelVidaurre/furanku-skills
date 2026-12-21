# How benchmark evidence reaches a launch

`routing-catalog.json` owns the capability data and built-in task preferences.
Each candidate is an exact agent/model/effort tuple. Its `methodology` names
the measurement and transform for each dimension; consult it when adding or
refreshing scores. Research notes alone do not update routing.

## Consumers

- `router.py brief` renders conservative scores, confidence, benchmark scale,
  assessment dates, source URLs, and uncertainty for the spawning agent.
- The spawning agent judges task fit using that brief
  and applicable preferences. There is no weighted overall score or automatic
  leaderboard winner.
- `check` enforces eligibility, features, launch surface, authentication,
  quota, and maximum-effort proportionality. It does not validate the selector's
  comparative benchmark reasoning or apply a minimum capability score.
- Crew consumes the resulting decision and launch tuple; it does not maintain
  a separate model ranking.

## Limits and maintenance

Capability data is a manually researched snapshot. A fresh brief refreshes
quota, not benchmark results. Assessment dates are displayed but do not expire
capability evidence automatically. Existing candidates can therefore have
older observations than newly added models.

Compare exact efforts on the same benchmark version and harness scale. A
normalized number is not a universal success probability. Conservative
deductions are documented estimates, not measured confidence intervals unless
the underlying source publishes an interval. Rank percentiles also depend on
the dated board population. Unknown means unmeasured, not zero capability.

Task-fit preferences are qualitative instructions, distinct from measurements.
API prices, benchmark dollars per task, output speed, and subscription quota
answer different questions. Local usage-drain reports are not automatically
ingested into routing, and no local evaluation feeds capability scores.

After an evidence refresh, validate the catalog and inspect the brief. Completion means each changed score has a source,
date, exact effort, scale, and documented conservative derivation; unsupported
dimensions remain unknown.

## Claude 5.5 evidence added on 2026-10-08

Sonnet 5.5 and Haiku 5.5 each expose all five efforts. Their verified model
IDs and modalities come from the official
[Sonnet overview](https://platform.claude.com/docs/en/models/sonnet-5-5/overview)
and [Haiku overview](https://platform.claude.com/docs/en/models/haiku-5-5/overview).
Claude Code requires v2.1.284 or later for Sonnet 5.5 and v2.1.293 or later for
Haiku 5.5; verify the installed launcher against the
[model configuration docs](https://code.claude.com/docs/en/model-config)
before launch. The catalog uses full model IDs because provider aliases can
resolve to older models. Catalog eligibility alone does not prove the installed
CLI can serve a model.

Independent exact-effort coding measurements come from
[CursorBench 4.0](https://cursor.com/evals). Vendor launch-table results on
Terminal-Bench or FrontierCode are separate evidence and do not populate the
CursorBench dimension. Each remaining measurement cites its operator in the
catalog. Performance in those operators' harnesses is not a local Claude Code
acceptance run.

## Claude Fable 5.2 evidence added on 2026-11-10

Fable 5.2 replaces Fable 5.1 at medium, high, xhigh and max. The model ID,
native 1M context (no `[1m]` suffix) and efforts come from the official
[Fable 5.2 overview](https://platform.claude.com/docs/en/models/fable-5-2/overview);
Claude Code requires v2.1.321 or later. Its reasoning cells are on AA
Intelligence Index v5.0.1, which the brief letters separately from the
v4.3.2 cells of older candidates: compare Fable 5.2 reasoning only with
other v5.0.1 cells. Its speed is AA's headline output speed, not the median
earlier cells record. UI, spatial-3d and task cost are unknown at every
effort; the only Arena WebDev row is an unvoted AutoEval estimate at xhigh.

## Gemini 4 (Antigravity) evidence added on 2026-12-11

Gemini 4 Carbon (`high`), Gemini 4 Neon (`high`, `xhigh`), and Gemini 4
Hydrogen (`high`, `xhigh`) are added on the `antigravity` (`agy`) harness.
Carbon has no `xhigh` effort in the Gemini API or `agy`. Model IDs, 1M shared
context, image/video modalities, and API defaults (`medium` for Carbon; `high`
for Neon and Hydrogen) come from the official
[Gemini API models](https://ai.google.dev/gemini-api/docs/models) and
[thinking guide](https://ai.google.dev/gemini-api/docs/thinking), paired with
[Antigravity CLI docs](https://antigravity.google/docs/cli/reference).

Reasoning cells are on `AA Intelligence Index v5.0.2` (where Terminal-Bench 4.1
superseded 4.0) and implementation cells are on `CursorBench 4.1`: the brief
letters both separately from older v5.0.1/v4.3.2 and CursorBench 4.0/DeepSWE
cells. Speed records AA's headline output speed. Design Arena 3D is populated
only for `neon/high` and `hydrogen/high` via their documented API default
(`high`, with the 0.05 inference deduction); Carbon's API default is `medium`,
so `carbon/high` and both `xhigh` cells stay unknown. Arena WebDev (`ui`) and
DeepSWE `task-cost` remain unknown across all five tuples. See the
[Gemini 4 capability note](../../../docs/research/gemini-4-antigravity-capability-evidence-2026-12-11.md)
for exact raw figures and caveats.

## GPT-6.3 Astra evidence added on 2026-12-11 (refreshed 2026-12-12)

`codex/gpt-6.3-astra` is added at `medium`, `high`, `xhigh`, and `max`. Model
ID, 1,050,000-token API context (272,000 default in Codex), `vision` modality,
and fixed efforts come from the official
[GPT-6.3 Astra model page](https://developers.openai.com/api/docs/models/gpt-6.3-astra)
and [Codex models docs](https://developers.openai.com/codex/models).
On 2026-12-12, exact-effort reasoning (`AA Intelligence Index v5.0.2`), agentic
(`AA-Briefcase v1.1 Elo, mapped`), and headline output speed were populated
from Artificial Analysis. CursorBench 4.1, Design Arena 3D, Arena WebDev, and
DeepSWE v1.1 had not yet published GPT-6.3 Astra rows, so `implementation`,
`ui`, `spatial-3d`, and `task-cost` remain `unknown`. See the
[GPT-6.3 Astra note](../../../docs/research/gpt-6-3-astra-capability-evidence-2026-12-11.md).

## Antigravity partner Claude 5.5 support added on 2026-12-17

`antigravity/claude-opus-5-5` (`low`, `medium`, `high`) and
`antigravity/claude-sonnet-5-5` (`low`, `medium`, `high`) are added on the
`antigravity` (`agy`) harness with `vision` support, matching the partner models
documented in [Antigravity models](https://antigravity.google/docs/models) and
verified via `agy` v1.5.32 (`xhigh` and `max` are rejected by `agy`).
`antigravity/claude-opus-5-5/high` and `antigravity/claude-sonnet-5-5/{low,medium,high}`
carry the catalog's existing exact-effort third-party benchmark rows (AA
Intelligence Index v4.3.2, CursorBench 4.0, AA-Briefcase v1.1, and Arena WebDev
for Sonnet 5.5 `high`), which already apply harness-transfer reserves.
`antigravity/claude-opus-5-5/{low,medium}` remain `unknown` launch-support-only
entries because exact-effort benchmark rows have not been assessed for those
tuples. All six candidates gate on Antigravity's `Claude/GPT` (`third_party`)
quota pool rather than the Gemini pool.

## Claude 5.6 evidence added on 2026-12-21

`claude-opus-5-6` and `claude-sonnet-5-6` are added on `claude` at all five
efforts, and Opus 5.6 on `cursor` as launch support only. Claude Code requires
v2.1.354 or later. The 5.5 candidates remain for zero-data-retention accounts,
which may lack Opus 5.6, and for Antigravity, which does not serve 5.6.

Reasoning cells are on `AA Intelligence Index v5.1` and implementation cells on
`CursorBench 4.1`: compare each only with cells on the same scale. UI,
spatial-3d, output speed and task cost had no usable exact-effort row on release
day. See the
[Claude 5.6 note](../../../docs/research/claude-56-capability-evidence-2026-12-21.md).
