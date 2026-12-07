# Record the step as skipped

Marks a step as not needed for this run and records why.

An agent records `step` of run `run` as skipped, with the reason `why` gives: `jam run skip <run> <step> --reason "<reason>"`.

Done when `jam run status <run>` shows `step` skipped.

```flow
icon: pen
iconColor: gray
inputs:
  run: The exact Jam attempt as subject:attempt.
  step: The Jam step that is not needed.
  why: What makes it unnecessary, as text or as a check result whose output says why.
```
