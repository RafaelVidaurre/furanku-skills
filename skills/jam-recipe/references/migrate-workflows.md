# Migrate a project to authored Jam workflows

1. From the project root, inspect `jam.config.json` for the installed toolkit path, custom recipe roots, budget names, checks and review requirements. List active graph roots with `jam pipeline runs --json` and their exact Jam attempts with `jam run status --json`. Inspect an individual ledger with `jam run status <subject>:<attempt> --json`. Preserve the existing definitions and run directories for recovery.
2. Install a tagged Jam release that ships these workflows and pins overmAInd 0.11.0. Use the jam-setup installer with `--project <root> --workflows`. Review the installer's preserved-file list. Keep existing project-owned Markdown for active roots. Compare any colliding definition to the release assets and merge the desired changes under a fresh workflow name. The installer records the hashes of the files it manages.
3. Choose the starting definition from this mapping.

| Legacy recipe | Authored workflow |
| --- | --- |
| asset | 3d-model |
| prop | 3d-prop |
| character | 3d-character |
| animation | 3d-animation |
| image | image-round |
| sfx | sound-effect |
| voice-line | voice-lines |
| provider-test | provider-test |

4. For a project-specific pipeline, copy the nearest installed workflow to a new lowercase filename under `.overmaind/workflows/jam/`. Set every opening visit's `with.workflow` to that filename without its extension. Apply the project's required outputs, dependencies, checks, human gates, budgets and deliverability to that Markdown. Put custom storage roots under the configured scratch, delivery or scan roots. Register executable checks and engine adapters in their existing project locations. Place project-specific shared definitions under distinct filenames and bind their declared inputs at each call site.
5. The root binds the opening result as `$first.run` on all paths. Children receive the attempt through `$input.run`. Bind the exact producing record to the review visit and route its `accepted` and `revise` outcomes in the caller. Keep the existing JSON recipes while historical attempts resolve them. A run whose ledger has a `workflow` field already contains its evidence contract.
6. Before real work, run `jam pipeline validate jam/<workflow>` and `jam run contract <workflow> --json`. In a disposable project, start the brief and supplied-material paths for the same subject. Confirm distinct attempts in the assignments, record a local fixture on each and exercise both catalog outcomes with `jam pipeline review` and `review-watch`. Confirm an old attempt still reports its original requirements. Check paid authorization and engine availability through fixture receipts and the configured adapters before requesting live work.

Resume an active legacy graph with its existing workflow root. For a ledger-only legacy attempt use `jam run next <subject>:<attempt>`. A new legacy ledger is an explicit opt-in with `jam run start <recipe> <subject> --legacy-recipe --brief <file>`.
