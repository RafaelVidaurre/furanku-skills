# Antigravity routing

`antigravity` is a harness identity (`agy` CLI) serving Google Gemini 4 models and partner models under Antigravity's own plan and quota pools. Keep its candidates and quota separate from `claude`, `codex`, `cursor`, `grok`, and rotating proxies. Catalog additions expand availability without changing user routes or preferences.

## Launch contract

The local Antigravity CLI (`agy` v1.5.32) and [official CLI reference](https://antigravity.google/docs/cli/reference) document `--model` and `--effort` as separate session flags alongside `agy models` for inventory discovery. Base model IDs pair directly with `--effort` (`agy --model <model> --effort <effort>`).

| Catalog model | Quota pool | Catalog efforts | CLI evidence |
| --- | --- | --- | --- |
| `gemini-4-carbon` | Gemini (`model:gemini`) | `high` | Available efforts: `low`, `medium`, `high` (`xhigh` rejected by `agy`, checked 2026-12-11) |
| `gemini-4-neon` | Gemini (`model:gemini`) | `high`, `xhigh` | Available efforts: `low`, `medium`, `high`, `xhigh` (checked 2026-12-11) |
| `gemini-4-hydrogen` | Gemini (`model:gemini`) | `high`, `xhigh` | Available efforts: `low`, `medium`, `high`, `xhigh` (checked 2026-12-11) |
| `claude-opus-5-5` | Claude/GPT (`third_party`) | `low`, `medium`, `high` | Available efforts: `low`, `medium`, `high` (`xhigh` and `max` rejected by `agy`, checked 2026-12-17) |
| `claude-sonnet-5-5` | Claude/GPT (`third_party`) | `low`, `medium`, `high` | Available efforts: `low`, `medium`, `high` (`xhigh` and `max` rejected by `agy`, checked 2026-12-17) |

Availability depends on the signed-in Google AI / Antigravity plan (for example, Carbon and Neon require a paid Google AI Pro, Ultra, or Enterprise plan; partner Claude 5.5 models require a paid non-trial Google AI Pro, Ultra, or Enterprise plan; Hydrogen is available on all plans). Before launch, confirm the requested tuple is available via `agy models` (or `agy -p "/effort" --model <model> --effort <effort> --output-format json` without sending a model prompt). A plan-ineligible or missing model is a launcher gap: report it and preserve the requested route.

Crew's [Antigravity profile](../../crew/references/seams.md#antigravity) maps these tuples to Orca's native `worker-start --agent antigravity --model <model> --effort <effort>` path and the `agy` terminal command.

**Complete when:** account plan eligibility and exact model/effort acceptance are verified, or the availability gap is reported without substitution.

## Quota contract

All `antigravity/*` routes bill Antigravity. Account reports and `--codexbar` checks read:

```sh
codexbar usage --provider antigravity --source cli --format json --no-credits
```

Window mapping follows the pinned [CodexBar Antigravity contract](https://github.com/steipete/CodexBar/blob/v0.77.0/docs/antigravity.md):

- **Gemini pool (`model:gemini`):** `antigravity-quota-summary-gemini-5h` (`Gemini 5-hour`) and `antigravity-quota-summary-gemini-weekly` (`Gemini weekly`), or legacy `primary` labelled `Gemini Models`. Gemini 4 candidates check all reported Gemini windows and take the lowest remaining percentage; 0% on either the 5-hour or weekly window refuses the launch as exhausted, while staying isolated from the Claude/GPT pool.
- **Claude/GPT pool (`third_party`):** `antigravity-quota-summary-3p-5h` (`Claude/GPT 5-hour`) and `antigravity-quota-summary-3p-weekly` (`Claude/GPT weekly`), or legacy `secondary` labelled `Claude and GPT`. Antigravity Claude/GPT candidates check all reported Claude/GPT windows and take the lowest remaining percentage; 0% on either the 5-hour or weekly window refuses the launch as exhausted, while staying isolated from the Gemini pool.
- **Fail closed:** unrecognized `extraRateWindows` IDs, an unmapped `tertiary` window, non-`cli` sources, missing windows for the candidate's pool, unrecognized Antigravity model families, or CodexBar errors leave quota `unknown` and require recovery or explicit acceptance.

On `agy` 1.2.2 and later, CodexBar's CLI source falls back to `agy -p /usage --output-format json` against the local `agy` binary. That reading measures the ambient local CLI login but returns no account email or plan identity, so account reports and quota summaries surface it as unattributed with a note explaining the missing identity. When a local HTTPS server supplies an email, the adapter preserves it.

**Complete when:** routing reports Antigravity's own Gemini and Claude/GPT windows (or an explicit unavailable reason), Gemini 4 and partner Claude/GPT checks each gate on their own pool alone, and any missing account identity is surfaced honestly.
