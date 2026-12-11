# Gates and review

Who must accept a step, how an agent reviews, and how a person's decision reaches the run. Flags are in [cli.md](cli.md).

## Who must accept

Each producing step names its gate, `human`, `agent` or `none`. Two settings move it:

- A workflow’s authored human gate remains required. For other gates, `review.mode` in `jam.config.json` can only lower gates: `agent` caps every gate at agent review, `none` records work with no gate. See [settings.md](settings.md#review-mode).
- `--human <steps>` on `jam run start` or `jam run set` can only raise them, for that run.

`jam run status <id>` shows the gate in force for each step and, when it differs from the recipe's, why.

## Agent review

Review once, against the brief, with the evidence the step already produced: the recorded files, their measurements, the renders or captures beside them.

- Open the files and look. A file that exists, a passing measurement or a provider's "success" says nothing about whether the result is right.
- Reuse evidence, whoever made it. Produce new evidence (another render, a rerun check) only when what is there is missing, stale or contradicted by something you see.
- Accept with the reason at record time (`jam run record ... --accept "<what you checked and saw>"`) or afterwards (`jam run review <id> <step> --accept --reason "..."`). Send back with `--revise --reason "<what must change>"`, or `--reject`.
- A revision is a new record of the step. Files under an accepted record are never replaced.

An accept whose reason could have been written without opening the files is a rubber stamp. Name what you looked at and what you saw.

## A person's decision

A `human` gate is met in one of two ways. Either way the run records who decided and through which channel.

**From a workflow.** Use the claimed review visit and its exact record as described under Workflow reviews below. An acceptance or revision advances the graph automatically.

**From the ledger.** `jam catalog open` starts the review site for this checkout if it is not running, and `jam run request-review <attempt> <step> --record <record>` submits the outputs the person is deciding and prints the review link. The files of a role that names its views (`keys`, such as a turnaround's front, side and back) are one decision with each file a view of it; any other file is a decision of its own. Additional process evidence stays in the run record. If the output cannot be displayed, record a displayable review subject as a recipe output or relay the person’s decision after they inspect the work. Give the person that link in the same message that says what they are deciding. The link opens on the computer where the project is, while the site runs; say so when the person may be elsewhere. Their decision is read by `jam run status <id>`: approving every part accepts the step; asking for changes or rejecting returns it with their comment.

**By relay.** When the person answered you directly, record their words:

```
jam run review <attempt> <step> --record <record> --accept --relay "<where they answered>: <their words, verbatim>"
```

A relay is honest only when the person was shown this exact candidate and answered about it. Quote them; do not paraphrase into an approval. Silence, a general "looks good" about something else, or an answer to a different question is not a decision. `--revise --relay` records a requested change the same way.

An agent's own `--accept` is refused on a human gate. Workflow submissions freeze the candidate’s recorded files, including outputs of non-deliverable image rounds. A ledger relay or a decision in the catalog does not finish a workflow visit waiting on its review; relay the answer to the visit with `jam pipeline answer`.

## Asking a person to review

One request, one decision. The message carries:

- what is being decided, in a sentence a non-programmer can act on ("Is this the barrel you want modelled?");
- the original images or the link, never a resized collage or a description in their place;
- what changed since they last looked, and any defect you already know of;
- the choices: accept, change something (say what), or reject.

Wording patterns are in [interaction.md](interaction.md#review-request). Work that needs the answer waits for it; independent work continues.

## Guarding a decision

`--record <record id>` on `jam run review` refuses the decision when the step has been recorded again since the candidate was reviewed. Use it when time passed between showing the work and recording the answer.

### Workflow reviews

From a claimed Jam human-review visit, run `jam pipeline review ROOT VISIT --claim CLAIM`. It publishes the exact candidate on the visit and waits for the person's review of kind `jam/catalog`. The overmaind viewer (`jam pipeline viewer`) shows the record as one item to decide, with Approve, Needs changes and Reject, a comment and room for overall words; each published image, model, sound take or clip is a view of it that the arrow keys step through, so a whole screen and its close-ups, or a before and after, are judged once. When the person sends it, overmaind runs `jam run decide`. That command records the verdicts and comments in the catalog against the candidate's submission and brings them into the run. It finishes the visit with the matching outcome: `accepted` when the record is approved, `revise` or `rejected` otherwise, or the step's only outcome. The visit's result names the record, its submission, the Jam `decision` and the person's `reason`, and lists the judged record under `items` with its id, record, verdict and comment. `jam run decide` reads only the catalog's review records, never the project's catalog sources, so it finishes well inside the ten seconds overmaind allows it. The same answer sent again, after a timeout or a killed attempt, records nothing new and returns the same outcome; a lock a killed attempt left on this machine is taken over.

When the person should choose exactly one of the published files, add `--pick`. The review then offers Choose; Choose, with changes; and Not this one, and the result names the choice under `chosen` and the changes asked for under `changes`. The three answers lead to:

- **Choose:** the record holding the chosen file is accepted, any other record on the visit is rejected, `changes` is null, and the visit takes the step's `accepted` outcome.
- **Choose, with changes:** the chosen record goes back with the changes and every other record is rejected. `changes` holds the chosen file's comment, then the person's words, and the visit takes the `revise` outcome. Nothing is accepted.
- **None chosen:** the person says what the next round needs. Every record goes back with their words and comments, `chosen` and `changes` are null, and the visit takes the `revise` outcome.

A step after a pick reads `chosen` and `changes` from the result. When both are set, it refines the chosen record with `changes` as the brief. When `chosen` is null, it starts a new round from the person's words. An answer choosing more than one, choosing with changes but saying no change, or choosing none without words is refused, and the person can send it again. A step accepted this way takes a later record like any other, and that record is reviewed again. Tell the person what they are deciding and that the review waits in the viewer. Then run `jam pipeline review-watch RUN VISIT --json` with the run and visit the review command printed; it returns the next assignment after the answer and can be repeated after a timeout.

When the person answered elsewhere, pass their verdicts on with `jam pipeline answer ROOT VISIT --verdicts '{"items":[{"id":"…","verdict":"approved"}]}' --relay "<where they answered>"`. The item IDs are the ones `jam pipeline review` printed under `items`. The catalog records a relayed answer as the relaying agent's, with where it was given and the person's words; an answer sent from the viewer is recorded as the checkout's git user. If the Jam extension is not enabled in `.overmaind/extensions.json`, the viewer says so and the visit waits for such a relay.

#### Replace a changed candidate on an open visit

1. Record the correction on the same Jam attempt and step with `jam run record <attempt> <step> ... --json`. Take the new ID from `records[].record`.
2. With the current claim, run `jam pipeline review-replace ROOT VISIT --claim CLAIM --record NEW_RECORD --json`. It checks that the ID is current for the visit's attempt and step, publishes that record, and updates the review on the same visit. An open pick keeps its choice mode. Earlier publications stay in visit history.
3. Tell the person the corrected candidate is ready in `jam pipeline viewer`. For a relayed answer, use the `items` from the replacement command. Use the `review-watch` command it prints to resume after the verdict. The review result names `NEW_RECORD`.

Replacement requires overmAInd 0.22.0 or later, which Jam toolkit 6.7.0 bundles. Before upgrading an active project to it, stop workflow writers and the viewer and back up the workflow state. Its first write upgrades the database to storage format 4, which earlier overmAInd releases refuse. Restart the viewer with the upgraded toolkit. [overmAInd 0.22.0 upgrade and rollback](https://github.com/RafaelVidaurre/overmAInd/blob/v0.22.0/docs/releasing.md#upgrading-to-0220)
