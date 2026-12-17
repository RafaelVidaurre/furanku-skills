# Crew seams

Crew is agnostic on two seams: the **orchestration mechanism** that launches, connects, and retires owners, and the **work record** that holds durable contracts. Read this when resolving either seam, configuring it, or authoring a mechanism manifest.

## Configuration layers

`assignment.py seams --repo <root>` resolves both seams with provenance. Layers, low to high—the highest layer that sets a seam wins that seam:

| Scope | Location |
| --- | --- |
| `global` | `~/.furanku-skills/crew/config.json` |
| `repo` | `<repo>/.furanku-skills/crew/config.json` |
| `machine-repo` | `~/.furanku-skills/crew/repos/<repo-key>.json` |

The repo key matches model-routing's: canonical Git common directory, or the resolved project path outside Git; `seams` prints each layer's exact path. Schema—both seams optional, a layer sets only what it decides:

```json
{
  "version": 1,
  "work_record": { "adapter": "beads" },
  "mechanism": { "id": "orca" },
  "mechanisms": {
    "claudex-workflow": { "disabled": true, "manifest": { "…": "…" } }
  }
}
```

`mechanism` selects the active mechanism. `mechanisms` is an optional registry of named mechanisms whose manifests stay configured while unused; set `disabled: true` on an entry to park it — selecting a disabled mechanism is refused by `seams` and `packet` until the flag is removed, and no configuration needs to be deleted or copied aside. A custom mechanism's manifest lives either inline as `mechanism.manifest` or in the registry entry; `seams` validates it and attaches the active mechanism's manifest to its output.

To change a seam: write the complete version 1 document at the user-selected scope, rerun `seams`, and confirm the seam reports the intended value and source scope.

## Selection precedence

For each seam independently: an explicit instruction from the principal for this session > the resolved configuration > the convention already in use (the tracker the repository visibly uses; the mechanism already coordinating this crew session) > the default. The mechanism default is `harness-native`. The work record has no default: when nothing resolves and no convention is visible, ask the principal—and record `{"adapter": "none"}` only after the principal accepts that results flow to them alone.

## Mechanism manifests

A manifest is the checkable statement of what a mechanism can honor; `packet` refuses any assignment outside it. Shape:

```json
{
  "mechanism": "<id>",
  "launchable_agents": ["<agent>", "..."],
  "launch_notes": { "<agent>": "<agent-specific launch mapping and evidence>" },
  "launch_argv": { "<agent>": ["<executable>", "--model", "{model}", "--effort", "{effort}"] },
  "principals": ["user", "commander", "captain"],
  "supervised_protocol": "<pointer to this mechanism's coordination procedure>",
  "isolation": false,
  "communication": "<how the assignment is launched and delivered, and how questions, escalation, status, and completion reach the principal>",
  "retire": "<how to enumerate and clean up the resources an assignment created>",
  "extras": { "<key>": "<anchored regex the --extra value must match, '' = any>" }
}
```

`launchable_agents` lists all and only the routing catalog's `agent` tokens the selected orchestration surface can start in the current session—the catalog's vocabulary, not the mechanism name. Crew's `brief` and `packet` commands inject this list into model-routing; direct router consumers pass the same list as `--launchable-via`. The selected `agent` is a capability identity for routing and gating, not a generic launch API parameter; each mechanism profile defines how the packet maps to its API. Resolve the list from the selected surface's current capabilities rather than wrapper-wide capability: a launcher that reaches models no other launcher can serve holds its own token, so omitting that token is what makes its models unreachable. Omit the token of any launcher this session will not use, including one whose registry entry is `disabled`—parking a mechanism does not by itself retire the routes that only it can serve.

`launch_notes` optionally maps a launchable agent to non-default field mapping and launch-evidence guidance. `packet` copies only the selected agent's note into both its structured output and `spec`; apply it before dispatch. Keep live CLI discovery in the note when the mechanism's convenience flags vary by version. `extras` declares the mechanism-specific fields every packet must carry.

Optional `launch_argv` templates accept only plain `{model}` and `{effort}` substitutions. Packets return the expanded argv and a POSIX-shell-quoted `launch_command`; use the argv with the target shell's quoting on other platforms. A `launch_warning` identifies tuple fields the template cannot set: resolve that gap before using the command. Templates are explicit configuration, not inferred from Orca's private settings. They provide custom launch commands without changing the guide's choice of normal versus recovery launch.

Optional `account_launch` maps providers to `command` (the default), `orca-native`, or `orca-account`:

- `command` binds the exact profile through `launch_argv`.
- `orca-native` limits collection and selection to the active Orca host account. Live command-registry discovery selects native `prepare_surface`; the packet emits `prepare_argv` / `prepare_command` and a `delivery_gate`. A fixed readiness-only Task or advertised prompt-free preparation preserves Orca's native user setup.
- `orca-account` measures all configured accounts. An active Orca-discovered account uses native preparation; an inactive discovered account uses `launch_command` with `prepare_surface: profile-command` through an Orca terminal. Those discovered bindings recheck Orca identity, readiness, and preparation/attachment capabilities before emitting a plan. Configured-only profiles also use the exact profile command, with terminal/attachment support and process/native identity checked at execution through the packet's `delivery_gate`; they require no Orca account registration. Both command paths require a template carrying model and effort and preserve the global active account.

Built-in Orca uses `orca-account` for Claude and Codex. Explicit native-only or chat constraints require `orca-native`; preserve their refusal rather than changing the model. [Orca](orca.md#account-bound-launches) owns process verification and task delivery for both paths.

Optional `principals` restricts supported `reports_to` values; omitting it allows user, Commander, and Captain. An unsupported relationship is refused before routing, never rewritten. Built-in Orca permits all three. Optional `supervised_protocol` adds the mechanism's coordination pointer to packets reporting to another owner; keep detailed rules in that referenced procedure. It does not override the live Dispatch's authority.

`isolation` means the mechanism can provide an isolated workspace; the packet labels it `isolation_available`. It does not choose placement for an assignment. Apply **Choose execution and placement** in `SKILL.md` before invoking any workspace creation command.

### harness-native (default)

Always available: the native coordination facilities of whatever harness is running. Resolve the native profile from capabilities visible in the current session, not from the launcher executable's name. Prefer a native orchestration surface that represents dependencies, shared progress, and correlated completion; use individual subagents or background agents when the harness has no such surface. Set `launchable_agents` to the catalog agent tokens that surface can actually start. A harness may serve multiple vendors through its own capability token, such as `cursor`; model vendor alone does not establish launchability.

#### Claude Code workflow profile

When the current harness exposes Claude Code's Workflow tool, use Workflow as Crew's orchestration surface. The manifest below describes stock Claude Code. A renamed or extended harness qualifies when the session exposes Workflow, but its own configured manifest is authoritative about which agents that Workflow can launch.

- Start one workflow run for each delegation batch owned by the spawning session. The script owns every `agent()` call: a Workflow agent cannot call Workflow, append calls to its parent run, or receive later sibling results through an inbox.
- Map a leaf assignment to one workflow agent and pass that assignment's packet `spec` unchanged as its prompt.
- Map a Captain assignment to one scripted lane: its first call receives the packet `spec` unchanged and may execute and return the completed result. If delegation is justified, it returns lane state and gate-checked Worker packets; the script launches those in dependency order, then calls the Captain with its original packet, prior state, and Worker results to integrate. State travels through script values rather than agent identity. A message to another session never substitutes for a lane call.
- Captain lane calls may implement and verify work, but dispatch remains with the script. They do not invoke `Agent`, shell launchers, or `SendMessage` to dispatch. Use an intentionally non-spawning `agentType` when the registry provides one, and treat any nested launch as a failed lane rather than hidden Worker progress.
- Pass each packet's selected `model` and `effort` as that call's `model` and `effort` options; the `spec` records them but does not enact them:

  ```js
  agent(packet.spec, {
    model: packet.routing.model,
    effort: packet.routing.effort,
  })
  ```

- Keep four namespaces distinct: the Crew `role` (`captain` or `worker`) defines ownership in the prompt; routing `agent` identifies a provider/launcher capability; `model` selects the model; Workflow `agentType` optionally selects a registered subagent definition. Omit `agentType` unless a specific type from the current Workflow registry is intentionally required, including a non-spawning Captain type. Never derive it from the packet's `agent`, `model`, or Crew `role`.
- If Workflow reports `agent({agentType}): agent type '<token>' not found` after a routing `agent` was copied into `agentType`, classify it as malformed field mapping rather than capability evidence; apply the mapping above and the failure recovery owned by **Spawn an owner**. If workflow progress reports that an environment or availability rule substituted a different resolved model, classify that as a capability refusal and follow the same recovery instead of accepting the substituted route.
- Encode dependency order once in the workflow script: await prerequisites before dependent agent calls, and run only independent assignments in parallel.
- Retain the session-scoped workflow run ID, durable script path, lane labels, packet pointers, and work pointers as coordination state. Use the workflow progress view and per-agent results for status, blockers, and completion; an `agent()` result is a value, not a durable agent address. Across sessions, continue from the script and work record rather than treating the old run ID as live.
- End the run at any decision that needs principal input. Return the question or blocker with accumulated lane state, obtain the answer in the spawning session, then start a new run whose script contains only the continuation and receives the original packet, that state, and the answer; do not use run resume to replay completed lane calls. Workflows do not accept mid-run user input.
- Stop an unfinished run through the harness workflow controls when its assignments are abandoned. A completed run needs no cleanup; preserve reusable workflow definitions unless the assignment created one solely for itself.

Use this manifest for the profile:

```json
{
  "mechanism": "harness-native",
  "launchable_agents": ["claude"],
  "isolation": false,
  "communication": "Launch a Claude Workflow with one scripted lane per Crew assignment. A Captain may complete directly or return Worker packets for the script to launch before its integration continuation. Deliver each initial packet spec unchanged, apply its selected model and effort, carry lane state through script values, and use a follow-up run for principal input.",
  "retire": "Stop an unfinished run through the harness workflow controls; completed runs require no cleanup, and reusable workflow definitions remain in place.",
  "extras": {}
}
```

**Complete when:** every assignment has a packet-backed lane whose requested model and effort were passed and whose resolved model shows no substitution; each Captain either returns verified direct work or integrates the script-launched Workers' results; the workflow script either omits `agentType` or identifies an intentionally selected type from the current registry without deriving it from packet fields; dependency order exists once in the script; session-scoped run and durable script, lane, packet, and work pointers are retained; no assignment was sent to an unrelated session; and any principal decision is a state-carrying boundary between new runs.

For another native harness, define a profile that names its strongest matching coordination facility and maps packet fields to that facility's API. Deliver the packet's `spec` unchanged and retain the facility's coordination pointers.

### orca

Read [Crew's Orca procedure](orca.md) before launching, supervising, or retiring an owner. It loads Orca's version-matched orchestration guide for Orca mechanics and adds Crew's role, routing, account, and resource rules. Orca supports cross-vendor launch, dispatch DAGs, terminals, and optional worktrees. Its manifest ships in `assignment.py`: `seams` attaches it when orca is selected, and `packet --manifest orca` resolves it by id — launchable agents `claude`, `codex`, `opencode`, `grok`, `cursor`, `antigravity`; isolation available; required extra `front_key` matching `<run-key>/<front>`. Selected launch notes carry wrapper-specific guidance into packets.

Pass `--extra front_key=<run-key>/<front>`. Use the packet's `orca_launch` fields for [tab naming and placement](orca.md#name-the-session).

### Cursor

Use routing agent `cursor` for models served through Cursor, regardless of model vendor. Read [Cursor routing](../../model-routing/references/cursor.md) for supported tuples, availability limits, and billing evidence before selecting or launching one.

The verified CLI accepts `cursor-agent --model '<model>[effort=<effort>]'`. Crew's Orca manifest expands this from the routed tuple. Discover any harness-native subagent model controls from the current session; a model available to the parent CLI need not be selectable for a native subagent. Include `cursor` in a native manifest only when that surface can honor the packet's model and effort.

For Orca, use [Custom model arguments](orca.md#custom-model-arguments) to create a terminal with the packet's command, verify the requested tuple, and attach the unchanged packet to that same terminal. Retain the command, readiness evidence, and Dispatch; the assignment creator owns terminal cleanup.

**Complete when:** the selected surface can honor the exact Cursor tuple, availability and tuple acceptance are verified, and delivery and cleanup ownership are recorded.

### Antigravity

Use routing agent `antigravity` for models served through the Antigravity CLI (`agy`). Read [Antigravity routing](../../model-routing/references/antigravity.md) for verified Gemini 4 and partner Claude 5.5 tuples, plan eligibility, and CodexBar CLI quota pools before selecting or launching one.

The verified CLI accepts `agy --model <model> --effort <effort>`, and Orca natively accepts `worker-start --agent antigravity --model <model> --effort <effort>`. Crew's built-in Orca manifest includes `antigravity` in `launchable_agents` and expands `launch_argv` to `agy --model <model> --effort <effort>` for direct terminal launches as well. Confirm account plan access via `agy models` (`gemini-4-carbon`, `claude-opus-5-5`, and `claude-sonnet-5-5` support up to `high`, while `gemini-4-neon` and `gemini-4-hydrogen` also support `xhigh`).

**Complete when:** the selected surface honors the exact Antigravity model and effort tuple, plan eligibility and launch evidence are verified, and resource ownership is recorded.

### Custom mechanisms

Anything satisfying the manifest—a renamed or extended harness, tmux sessions, cloud sessions, another orchestrator. Store the manifest in configuration as `mechanism.manifest`, or under `mechanisms.<id>.manifest` to keep it registered while another mechanism is active; the mechanism's `communication` string must name its launch, delivery, and reporting procedures, while `retire` names cleanup. Write both so a cold agent can execute them. This is also how to pin a custom harness to a preferred native facility when capability discovery would be ambiguous:

```json
{
  "version": 1,
  "mechanism": {
    "id": "my-workflow-harness",
    "manifest": {
      "mechanism": "my-workflow-harness",
      "launchable_agents": ["claude", "codex", "grok"],
      "isolation": false,
      "communication": "Launch the harness Workflow facility with one scripted lane per assignment, applying the Claude Code workflow profile above. Captains can complete directly; the script launches any delegated Workers and returns their results to the Captain.",
      "retire": "Stop unfinished workflow runs through the harness; completed runs require no cleanup.",
      "extras": {}
    }
  }
}
```

Custom Workflow profiles apply the Workflow field mapping above. Their `launchable_agents` values use the capability vocabulary defined under Mechanism manifests; provider/model reachability affects routing and gating, not `agentType`.

## Work-record adapters

The adapter names the tracker; `--work-ref <adapter>:<ref>` points a packet at an existing contract. `--request` bootstraps the first record with the resolved adapter; pass `--work-record <adapter|none>` only for a session override.

| Adapter | Record | Example ref |
| --- | --- | --- |
| `beads` | Beads issue via `bd` | `beads:abc123` |
| `github` | GitHub issue via `gh` | `github:#42` |
| `file` | In-repo document | `file:docs/tasks/shell-palette.md` |
| `none` | The verbatim request is the whole contract | — |

Any other tracker the project uses (an MCP tracker, another CLI) is a valid adapter token; the project's own docs define how to read and write it. Whatever the adapter, the role contracts' rule is constant: durable contracts, results, and remaining work live in the work record when one exists; with `none`, they flow to the principal.
