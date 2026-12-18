# furanku-skills

Tools and skills that help **AI coding agents** work the way you want on your projects.

If you use Claude Code, Codex, Cursor, or a similar agent, this repo gives you:

1. **Skills** — short instruction packs the agent can load when the task matches (install once, then ask in normal language).
2. **A command-line tool** — `furanku-skills`, with namespaces such as [guidance-composer](skills/guidance-composer/README.md) for picking engineering principles and writing them into your project so agents keep following them.

You do not need every skill. Install what matches how you work.

Quota-aware routing uses the official CodexBar CLI. See [CodexBar setup](skills/codexbar/SKILL.md) and [account configuration](skills/model-routing/references/accounts.md).

## Install skills

[Agent Skills](https://agentskills.io) are portable. From any project:

```bash
# all skills from this collection
npx skills add rafaelvidaurre/furanku-skills

# or just one
npx skills add rafaelvidaurre/furanku-skills --skill guidance-composer
npx skills add rafaelvidaurre/furanku-skills --skill testing-best-practices
```

After install, talk to your agent as usual. When a skill fits, it should load and follow it.

The picker shows skills in groups: most live in the main (**General**) group; skills still proving themselves appear under **Experimental** (currently `council`, `codemap`, `usage-drain`, `promo-music-video`, `token-speed`, `human-playtest`, and `winremote-host-runs`); the optional game-content toolkit appears under **Jam** (the `jam-*` skills, [below](#jam-game-content-toolkit-optional)).

## Command-line tool

The collection ships one CLI: **`furanku-skills`**.

### Quick start (recommended)

From a checkout, in **your project** directory:

```bash
node /path/to/furanku-skills/bin/furanku-skills.js
# or jump straight into setup:
node /path/to/furanku-skills/bin/furanku-skills.js init
```

Via npx:

```bash
npx furanku-skills
npx furanku-skills init
```

With no command, the CLI opens an **interactive menu** (setup wizard, agent files, guidance, help). The **init** wizard walks you through:

1. **Agent instructions** — create `AGENTS.md` and a `CLAUDE.md` → `AGENTS.md` symlink  
2. **Install skills** — hands off to interactive `npx skills@latest add rafaelvidaurre/furanku-skills` (the skills CLI owns the picker)  
3. **Project guidance** — optional [guidance-composer](skills/guidance-composer/README.md) setup  

Non-interactive (agents / CI):

```bash
# sensible default: AGENTS.md + all skills, no guidance yet
npx furanku-skills init --yes

# pick pieces explicitly
npx furanku-skills init --yes --agents-md --skills guidance-composer,testing-best-practices --no-guidance
npx furanku-skills init --yes --no-skills --guidance simplest-current,prefer-libraries --guidance-mode inline
```

### Commands & namespaces

| Command / namespace | What it does |
| --- | --- |
| **`init`** | Interactive (or flagged) project setup — agents file, skills install, guidance |
| **`agents-md`** | Only create empty `AGENTS.md` + `CLAUDE.md` → `AGENTS.md` symlink |
| **`guidance-composer`** | Compose engineering rules from a catalog into the project ([guide](skills/guidance-composer/README.md)) |
| **`menu`** | Open the interactive menu explicitly (same as running with no command) |
| **`version`** | Print the installed version |

```bash
node bin/furanku-skills.js help
node bin/furanku-skills.js agents-md --yes
node bin/furanku-skills.js guidance-composer list
node bin/furanku-skills.js guidance-composer inject --ids simplest-current --mode inline --harness agents --yes
```

## Skills (what each one is for)

### human-playtest

**Useful if:** you want to speak feedback while using an app, website, prototype or game, or turn an existing recording into reliable notes.

Choose a window by clicking it, or select a display or area. Combine timed screenshots with continuous video or clips around speech. Microphone and Inputs start enabled. The picker remembers your choices per project. Pause or stop from the floating timer or menu bar.

The review opens in your browser. Search findings, play the action with commentary and enlarge screenshots. The viewer follows your system appearance by default. Use the icon beside **Summary** to choose System, Light or Dark.

Open an older report with “show my last playtest” or ask for a portable ZIP. Extract it and open `report.html` offline. See [report commands](skills/human-playtest/references/reports.md) for reading, packaging and cleanup.

[Exported clips](skills/human-playtest/references/review.md#5-export-playable-evidence) and selected stills travel with each finding. Audio excerpts cover periods without video. By default the three most recent reviewed sessions per project keep their raw media. Reports survive raw media cleanup.

```sh
npx skills add RafaelVidaurre/furanku-skills -g --skill human-playtest
```

For a pinned install, replace the repository name with the full GitHub URL of the reviewed skill folder at a tag or commit. To select Codex and Claude Code, append `--agent codex claude-code`.

Wait for the red timer before playing. If recording stops early, a local alert stays visible until dismissed. See [Mac setup and direct launch](skills/human-playtest/references/install.md), [input scope](skills/human-playtest/references/capture.md#input-evidence) and [retention settings](skills/human-playtest/references/configuration.md#retention).

```text
> Record this app window and my voice while I give feedback.
> Pause this playtest while I switch accounts.
> Review the playtest recording and organize the feedback by topic.
```

---

### guidance-composer

**Useful if:** you want agents to follow a few explicit principles (for example “keep it simple,” “don’t keep old APIs around”) without rewriting those rules every chat.

**What it does:** offers a catalog of short, opinionated rules. You pick which ones apply. They are written into a file your agent already reads (often `AGENTS.md`), or into a linked doc.

You can use the **CLI yourself** or ask an agent to help you choose. Details: [guidance-composer README](skills/guidance-composer/README.md).

```text
> Help me set up project guidance — simplest path, no backward compatibility.
> What guidance options are in the catalog?
```

---

### testing-best-practices

**Useful if:** you want better automated tests — clearer failures, less brittleness, less noise — without being forced into one testing religion.

**What it does:** steers the agent to treat each test as *evidence* for behavior that matters, to skip and prune low-signal tests, to run only the tests a change can affect (the full suite stays a release gate), and to match your project’s language and tools.

```text
> Add tests for this change using the project's conventions.
> Which tests do I need to run for this change?
> Review this test suite for flaky or low-value tests.
> What's the smallest useful test for this database path?
```

Optional deep dive: [interactive testing guide](artifacts/testing-best-practices.html).

---

### prr

**Useful if:** product decisions get lost across chats, agents, or weeks — and you want a durable, trustworthy record of what the product is supposed to be.

**What it does:** preserves confirmed product intent in `prr/`, including the context and boundaries a later agent needs to make the same decisions. Agents consult it before planning, changing, reviewing, or evaluating product behavior, and capture new intent as it emerges. Verbatim sources support the record; implementation status stays in the work tracker, while development methods and internal designs stay in engineering guidance. It screens entries for a concrete future product decision and checks relevant requirements for superseding decisions before use. It earns its cost by preventing lost constraints and repeated decisions.

```text
> Start tracking product requirements for this project.
> Digest the tentative requirements and open questions.
> Audit the PRR — anything unconfirmed or contradictory?
```

---

### progress-report

**Useful if:** you want a clear status of what changed recently, what’s in flight, and what’s blocked — based on real project evidence, not vibe.

**What it does:** writes a human-readable progress report over several time windows (fresh work through about the last month). It remembers past findings in a machine-local ledger outside your repo, so nothing lands in your commits, diffs, or merges.

```text
> Give me a progress report for this project.
> Summarize status and progress for the last week.
```

---

### agent-readable-logs

**Useful if:** your agent keeps dumping whole log files into its context, can't find where a dev server or test run wrote its output, or logs drift back into free text a few commits after you cleaned them up.

**What it does:** gives every emitter one stable, bounded read command, fixes a one-event-per-line record shape mapped to the OpenTelemetry log data model, makes project-owned scripts fail with an actionable last line, and publishes a short `## Logs` block in your `AGENTS.md`. Once adopted, it fires on changes that add an emitter or touch a log call site, and ships a validator you can run in CI so drift fails the build.

```text
> Set up agent-readable logging for this project.
> Audit our logs against the agent-readable-logs contract.
> I added a worker; bring its logs in line and update the Logs block.
```

---

### decision-trail

**Useful if:** an agent (or you) will make a series of important choices and you want a compact log you can review later without replaying the whole session.

**What it does:** appends a simple table of decisions, reasons, evidence, and results (local by default).

```text
> Keep a decision trail while you work through this migration.
> Leave a reviewable record of the important calls.
```

---

### council (experimental)

**Useful if:** a decision is hard enough that you want several AI models to argue it out before you trust a single answer.

**What it does:** your agent runs a moderated “council”: multiple models take positions, challenge each other, and vote. You get a verdict plus dissent — not one model talking to itself.

```text
> Council: should we migrate this service from REST to gRPC?
> Council of 5 — brainstorm product names.
```

First use walks you through approving which model tools may run on your machine.

---

### codemap (experimental)

**Useful if:** you want to understand how a codebase is structured and what depends on what, at the altitude you need, without reading it file by file.

**What it does:** builds a standalone HTML explorer that adapts to the repository: one product opens on its system picture; independently meaningful projects can open on a landscape with shared components. Evidence-backed views explain behavior such as request branches, game loops, ECS state and declared infrastructure. Within each project, available lenses show **Purpose** (people, running parts and traffic), **Layers** (runtime and dependencies), **Ships in** (library reach), **Size & activity** (code volume and recent changes), and **Contracts** (shared schemas and their consumers); empty lenses are omitted. Areas open into components, modules and files, with evidence cards and dependency health findings. Scripts collect tracked paths, supported-language imports and git history; your agent supplies grounded descriptions and source excerpts; Jev judges project boundaries, memberships, kinds, useful views and component groupings. Exact-input caching preserves decisions, uncertainty stays visible, and deployment declarations are never presented as live infrastructure. Requires a Gateway key configured through Codemap; existing shared keys remain readable.

```text
> Build a code map of this repo.
> How is this codebase structured? What depends on what?
> What would a change to the protocol crate reach? Where is work happening?
> Update the code map, then open it.
```

---

### usage-drain (experimental)

**Useful if:** you want to see which model and effort level is using Codex, Claude, or Grok.

**What it does:** reads local session logs and ranks model and effort by what they consumed. Codex prices calls from the published credit card and splits the weekly meter's rise across those calls. Claude prices calls from the published API card (cache write and cache read on their own rates). Grok uses the dollar cost already recorded on each turn. Codex starts at the latest weekly reset. Claude and Grok logs do not store that reset, so they start at the trailing 7 days unless you name a range. The log shape and the rate cards still move, so this skill is experimental.

```text
> What is draining my usage?
> Break down Claude usage since Monday.
> Grok usage from Monday through Wednesday.
```

---

### promo-music-video (experimental)

**Useful if:** you have a song and want to turn it into a music video promoting your product, or want to check lyric timing before choosing the visuals.

**What it does:** takes the work through a timed-lyrics preview, visual direction, credible product footage, music-driven motion, render checks, and playable downloads. It includes a Remotion/FFmpeg route while keeping the product, visual style, and editor adaptable.

```text
> Use promo-music-video to turn this song into a video for my product. Start with a timing preview.
> Polish this product music video: the footage is soft and text collides during transitions.
```

### token-speed (experimental)

**Useful if:** you want to see how fast each model and effort level is producing tokens, and to change the time step, the range, and which models are on the chart.

**What it does:** reads local session logs and opens one HTML chart of output tokens per second. A point is a Codex or Claude response, or a Grok turn. Tool execution sits outside the clock. Codex times reasoning and message items. Claude times the request until the last streamed fragment, which includes time to first token. Grok sums the model loops in a turn. The scanned window is the trailing 7 days unless you name a range. The log clocks differ and may move, so this skill is experimental.

```text
> How fast are my models generating?
> Chart tokens per second for Codex since Monday.
> Open token speed for Claude, last 24 hours.
```

---

### winremote-host-runs (experimental)

**Useful if:** your agents build, test or benchmark on a Windows machine they reach over the network, and several of them share it.

**What it does:** runs each command through a queue on the Windows machine, where it keeps running if the agent disconnects, is cleaned up when it ends, and declares the folders, ports or desktop it uses, so conflicting work waits instead of colliding. It moves files with hash checks, and walks through setting up a Windows host and connecting agent machines. It needs the [host-runs build](https://github.com/RafaelVidaurre/winremote-mcp) on both machines, a fork of [winremote-mcp](https://github.com/dddabtc/winremote-mcp), so it is experimental until that work is upstream. See the [skill](skills/winremote-host-runs/SKILL.md).

```text
> Run the test suite on the Windows host and bring back the report.
> Set up this Windows PC as a winremote host for my agents.
> Benchmark this build on the host with nothing else running.
```

---

### Jam: game content toolkit (optional)

**Useful if:** you are making a game and want agents to take art, models, sound and voice from a brief to delivered files by a written workflow, with every paid job and every approval on record.

**What it does:** the `jam-*` skills share one toolkit that `jam-setup` installs into your project (by default `tools/jam/`). Use `jam workflow templates` to browse starters and `jam workflow add 3d-prop` to copy the one you want. Edit your workflows and shared steps under `.overmaind/`. The `jam` command runs the graph, checks each record, and tracks paid jobs. Reviewers approve or return an exact candidate in the local catalog. Project-owned Markdown survives upgrades, and existing JSON recipe attempts remain readable.

| Role | Skills |
| --- | --- |
| Entry | `jam-setup` installs, upgrades and configures. `jam-recipe` starts, resumes and adapts authored workflows. `jam-providers` shows which providers the project can use, what each makes, whether each is callable and what is left on each account |
| Operations | `jam-style`, `jam-concept`, `jam-turnaround`, `jam-3d-model`, `jam-3d-retopo`, `jam-3d-uv`, `jam-3d-texture`, `jam-3d-rig`: one operation each, usable inside a workflow or alone |
| Animation | `jam-3d-animate` defines a clip with you, makes it by the route your setup allows and checks it on your rig. `jam-3d-retarget` moves animation between humanoid skeletons. `jam-3d-motionbricks` generates in-between motion with NVIDIA MotionBricks on a machine that meets its requirements |
| Engine | `jam-engine` chooses, uses and writes engine adapters. `jam-engine-unreal` and `jam-engine-godot` supply the Unreal Engine and Godot adapters |
| Catalog | `jam-catalog` browses, organises and reviews content, and extends the catalog with plugins |
| Audio | `jam-sfx` for sound effects, `jam-voice` for voiced dialogue |

```bash
npx skills add rafaelvidaurre/furanku-skills --skill jam-setup jam-recipe jam-providers jam-style jam-concept jam-turnaround jam-3d-model jam-3d-retopo jam-3d-uv jam-3d-texture jam-3d-rig jam-3d-animate jam-3d-retarget jam-3d-motionbricks jam-engine jam-engine-unreal jam-engine-godot jam-catalog jam-sfx jam-voice
```

```text
> Set up jam in this project.
> Help me find an art style for my game.
> Run the prop workflow for a wooden barrel.
> Make a two-second wave for our rigged hero.
> Give me the review link.
> Our props get a paint-over before the turnaround. Add that step to our workflow.
```

**Engines and providers.** Engines and vendors are named only where naming one is the point: an engine's adapter skill, engine presets, provider descriptors and provider pages, and a provider's own skill (`jam-3d-motionbricks`), which names its own vendor and no other. A test in this repository fails when any other jam skill, recipe or toolkit source names one. Work ends at neutral files (GLB, PNG, WAV). An engine adapter supplies the engine's conventions and, optionally, commands that import and inspect; with no adapter the engine steps are skipped and the run still delivers. Generation services are described by data files, and the agent drives each service's own tool. Descriptors ship for Meshy, Scenario, Tripo, ElevenLabs, NVIDIA MotionBricks, the Codex CLI's image tool and the agent's own image tool; you use your own accounts, and paid work is off until you set a limit.

What has been validated and what has not:

- The toolkit has automated tests for recipes, runs, the ledger, delivery and the catalog, and a run completes with no engine adapter.
- The Unreal adapter was extracted from a game made in Unreal Engine 5. Apart from the content inventory, the previews and the animation import, it has not been rerun in an editor since it was generalized; `jam engine docs validation` lists each script's status.
- Animation: one clip went through the whole `animation` recipe on a bound test humanoid: key poses retargeted onto MotionBricks' skeleton, generated on a host that meets MotionBricks' requirements, retargeted back, checked (the check caught the generator's foot drift and ground penetration), imported into an engine through its adapter and delivered. The check, the root convention and retargeting also have tests on generated clips with faults of known size. Real characters, captured or library motion, hand-keyed clips and other generating hosts are untried; each skill's `references/validation.md` has the numbers.
- The Godot, Unity and web entries are facts-only presets taken from each engine's documentation. Nothing was imported against them.
- Each provider page under `tools/jam/docs/providers/` says which facts were observed and which were read from the vendor's documentation.

**Changed from version 1:**

- `jam pipeline list` shows the installed workflows. See the [migration guide](skills/jam-recipe/references/migrate-workflows.md) for the corresponding legacy recipe names.
- `jam-3d`, `jam-3d-prop` and `jam-3d-character` are gone. `jam-recipe` is the entry point, and `jam pipeline show jam/<workflow>` gives its inputs. The prop and character procedures are the `3d-prop` and `3d-character` workflows with a guide per step; rigging is `jam-3d-rig`; fitting a rig to the Unreal Mannequin and the import scripts moved into `jam-engine-unreal`. The swappable character parts and outfit workflows were one game's assembly and were dropped; `jam-recipe` shows how a project adds such steps to its own workflow.
- Steps are recorded with flags, and the tool hashes, measures and validates. No command takes a hand-written JSON record.
- One review system: a person approves in the catalog, or an agent records the person's answer as a relay with their words. One setting lowers the gates for a crunch.
- Spending has a limit per asset and a total per provider, in that provider's own unit, plus an optional standing authorization in your words.
- Engine conventions moved out of asset profiles into engine adapters; profiles became budgets.
- To upgrade a version 1 project, ask the agent to set up jam again. The installer migrates the configuration and version 1 runs stay readable.

---

### crew

**Useful if:** you run multi-agent work and want clear ownership (who plans, who implements, who reports to whom) instead of a pile of unnamed agents.

**What it does:** defines simple roles — optional overall coordinator, lead for a larger front of work, and people focused on one concrete outcome. Model picks come from `model-routing`. Works with whatever your setup already has: the harness's strongest suitable native orchestration surface (Claude Workflow where available), or any orchestrator and issue tracker you configure per machine or project.

```text
> Act as Commander and coordinate my projects without editing project files.
> You are Captain for the editor work. Report to me.
> Use GitHub issues as Crew's work record in this repo.
```

---

### model-routing

**Useful if:** an agent is about to spawn or delegate work and you want the agent/model/effort pick to be evidence-based, quota-aware, and auditable — not vibes.

**What it does:** compiles a routing brief (research-backed candidates, your preferences, live quota), lets the spawning agent choose, then gate-checks the pick: disabled candidates, missing features, agents the mechanism cannot launch, and exhausted quota are refused with reasons, and unknown quota needs an explicit sign-off.

**Guided setup:** [Configure routing and recovery](skills/model-routing/references/setup.md) through an idempotent preview/apply flow. Shipped policy has no preferred models. Quota readings default to 30-minute freshness; a 5% reserve diverts work only when a ready equivalent exists. Choose whether usage limits trigger an alternative, a question, or a bounded wait, and whether unanswered questions stop work or permit continuation after a configurable window (default 10 minutes). Crew uses the orchestrator's existing lifecycle and failure evidence. Jev routing is retired; Codemap owns its separate Gateway setup.

Use `/model-routing accounts` (or `list`) for account quotas through CodexBar CLI. Use `/model-routing models` to see effective model and effort states. Use `/model-routing set explicit gpt-6-astra high --agent codex` to require an explicit user request for that combination; `enabled` and `disabled` are the other states. When a combination has several launch surfaces, specify the agent or ask for all of them. The skill runs the configuration helper and shows the effective result.

```text
> Which model should own this refactor? Show me the routing brief.
> Prefer terra for bulk edits in this repo.
> Show the effective routes for this repository.
```

## Repository layout

```text
.claude-plugin/
  marketplace.json # skill groups shown by `npx skills` (e.g. experimental)
skills/
  <name>/
    SKILL.md       # what the agent follows
    README.md      # human docs (where present)
    references/    # extra detail the skill loads when needed
    scripts/       # helpers
    assets/        # templates the skill copies (where present)
    bin/ lib/ test/ # CLI-bearing skills only (guidance-composer)
```

## License

See [LICENSE](LICENSE). Issues and contributions welcome.
