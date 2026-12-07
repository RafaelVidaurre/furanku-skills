# Record the step as skipped

An agent records a Jam step as not needed for this run, with the reason.

Record `step` with the reason `why` gives: `jam run skip <run> <step> --reason "<reason>"`.

Done when `jam run status <run>` shows `step` skipped.

```flow
icon: pen
iconColor: gray
inputs:
  run: The exact Jam attempt as subject:attempt.
  step: The Jam step that is not needed.
  why: What makes it unnecessary, as text or as a check result whose output says why.
```
