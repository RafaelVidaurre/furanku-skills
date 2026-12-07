# Engine import

Imports a run's accepted files into the engine when the project's engine adapter imports that kind, and records the import as skipped when it does not.

```flow
internal: true
icon: package
iconColor: gray
categories: [Engine]
inputs:
  run: The exact Jam attempt as subject:attempt.
  kind: The engine import kind, exactly as `jam engine import --kind` takes it.
  target: For an animation, the engine id of the skinned asset it plays on, or its import receipt; null for any other kind.
outputs:
  import: $last
```

```jam-record
id: import
title: Engine import
optional: true
run: ["engine", "import"]
review: none
```

## Check the adapter imports this kind

```flow
id: supported
use: ../../steps/jam/engine-command.md
with:
  command: import
  kind: $input.kind
```

| Outcome | Next step |
| --- | --- |
| pass | [Import into the engine](#import) |
| fail | [Record the import as skipped](#skip) |

## Import into the engine

```flow
id: import
with:
  run: $input.run
  kind: $input.kind
  target: $input.target
```

An agent imports the run's accepted files through the engine adapter: `jam engine import --kind <kind> --run <run>`, adding `--target <target>` when `target` is set.

Done when the command prints the engine's asset ids and records the import step; report the receipt it prints. A size, pivot or axis mismatch it reports is fixed in the adapter's facts, not in the files.

| Outcome | Next step |
| --- | --- |
| done | [end](#end) |

## Record the import as skipped

```flow
id: skip
use: ../../steps/jam/skip.md
with:
  run: $input.run
  step: import
  why: $last
```
