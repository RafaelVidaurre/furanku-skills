---
name: jam-recipe
description: Make game content with Jam's authored Markdown workflows. Use when starting a model, prop, character, animation, image round, sound effect, voice batch or provider test, bringing supplied material into a pipeline, resuming a Jam attempt, or adapting a project's steps, checks and review gates.
---

# Jam workflows and runs

Use the project's `toolkit` in `jam.config.json` for the launcher. The default `jam` command below is `node tools/jam/jam.mjs`.

## Start or resume

1. Check `jam pipeline runs --json` for work already underway. Resume its root with `jam pipeline resume <root> --json`. Keep the root, visit and claim from the assignment.
2. For new work, use `jam pipeline list` to find a project workflow. If the project wants a starter, use `jam workflow templates`, then `jam workflow add <template>` for the chosen workflow. Read `jam pipeline show jam/<workflow> --json` for the named starts and their exact inputs.
3. Run `jam pipeline start jam/<workflow> --name "<subject>" --input '<JSON>' --json`. For example, an image round takes `{"subject":"harbour-study","brief":"Compare two shoreline silhouettes"}`. The opening visit creates the Jam attempt. Supplied files enter through the start that names the file, source and rights. After an interrupted start, find the existing root before retrying.
4. Work the current assignment using its explicit inputs, craft guide and exact `subject:attempt`. Keep files under the attempt directory from `jam run where <attempt>`. Record outputs and evidence before reporting completion. Report the exact record ID from `records[].record` when the next visit reviews it. Publish visual records with `jam run publish <attempt> <step> --record <record> --json` and attach the receipt to the visit as its instructions direct.
5. Advance with `jam pipeline done <root> <visit> --claim <claim> --result '<JSON>' --json`, adding the authored `--outcome` for a branch. For a person's review use `jam pipeline review <root> <visit> --claim <claim> --json`. If the candidate changes while the visit is open, record the correction and use `jam pipeline review-replace <root> <visit> --claim <claim> --record <new-record-id> --json`. See the toolkit's `docs/review.md#replace-a-changed-candidate-on-an-open-visit`. Tell the person it waits in the overmaind viewer, then use the `jam pipeline review-watch` command printed by Jam.
6. Report the delivered path or diagnostic result, who accepted the work, provider spending, and any open decision. `jam run status <attempt>` gives the evidence and ledger for that exact attempt.

Before a paid operation, check the project's caps and the person's authorization, open the job on the assigned attempt, then settle it from provider evidence. Recover outstanding jobs before resubmitting. The installed toolkit's `docs/providers.md` and `docs/task-intent.md` describe the ledger and authorization rules.

## One operation, several steps

When one operation produced several outputs, record the affected steps together with their evidence on the same attempt, for example `jam run record <attempt> topology uv texture --file model=<glb> --note "<what was done>" --tool "<tool>" --accept "<what was checked>"`. Jam applies each step’s checks and gates and writes the batch only if all pass. Continue through the caller’s route for that result.

## Adapt a workflow

Edit the project Markdown. Bind every reusable step input with `with` and write its outcome routes at the call site. The workflow's introductory `jam-workflow` block sets its evidence policy, including budget, style and deliverability. Each producing visit or shared step declares its `jam-record` with its stable id, output roles, checks, review level and paid permissions. A single-record child can declare its output contract in its introduction. The caller can refine that contract in `jam-workflow.records.<visit-id>`. `needs` names the accepted records that an output stands on. Register project checks in `jam.config.json`.

For a project cutover, follow [migrating project workflows](references/migrate-workflows.md). Validate the routes with `jam pipeline validate jam/<workflow>` and the evidence rules with `jam run contract <workflow> --json`, then exercise a fresh fixture attempt. Jam freezes the expanded evidence contract in each new attempt. Preserve the exact attempt from the opening result in every call, and pass the produced record ID into each review.

## Recover a legacy run

A ledger without a `workflow` snapshot resolves its original JSON in `jam/recipes/` or the toolkit's shipped recipes. Retain those files while old runs need them. Resume an existing overmAInd root in place. For a ledger-only run, `jam run next <subject>:<attempt>` gives the next work, review, job recovery or delivery action. Use `jam run start <id> <subject> --legacy-recipe --brief <file>` only when explicitly continuing to create runs under that legacy definition. See [legacy JSON authoring](references/authoring.md) for its overrides.
