# Perform a Jam operation

Follow the action in `evidence.action`. For `work`, produce or revise the named output, record it, and report this visit complete. For `review`, inspect the recorded candidate or request the human decision specified by its gate.

Use the exact Jam attempt in `run`. The `evidence` input describes its current record, the skill and guides for this operation, required files, gate and available commands. For commands beginning with `jam`, use `node <toolkit>/jam.mjs` from the project. Apply project guides before inherited defaults.

Read the named skill for its craft instructions. The current overmAInd visit supplies the operation. Record outputs, checks and evidence in Jam. When one operation produced several steps, Jam can record them together. The graph will recognize the accepted records.

If another decision is needed, keep the claim and report `jam pipeline wait <root-run> <visit> --claim <claim> --approval --reason "<decision needed>"`. When the provider confirms a job is executing, replace that wait with `--processing --reason "<what the provider is doing>"`. Use a plain wait for queued work. If the decision or provider job finishes and local work continues on this visit, use `jam pipeline wait <root-run> <visit> --claim <claim> --clear`.

For a human gate, run `node <toolkit>/jam.mjs pipeline review <root-run> <visit> --claim <claim>` with your current assignment. It publishes the candidate on this visit and waits for the person's review in the overmaind viewer, where they judge each file. Their verdicts are recorded in Jam and finish the visit. Tell the person what they are deciding and that it waits in the viewer, then run the `jam pipeline review-watch` command it printed. A timeout returns the command to wait again. When the decision arrives, follow the returned assignment. For an agent gate, inspect the evidence and record what you found. For a revision, use the recorded reason and create a new candidate. Before any paid operation inspect existing jobs and obtain the applicable spending authorization.

After recording images, models, sound or video clips, stage that exact Jam record with `jam run publish <subject:attempt> <step> --record <record-id> --json`. Pass its receipt to `jam pipeline done` with `--publication <receipt> --relation made`. Use `reviewed` when reporting a review of someone else's output. A record without such files returns a null receipt. Report the Jam record or review reference as the visit result. The following check reads Jam to decide whether to advance or revisit this operation.
