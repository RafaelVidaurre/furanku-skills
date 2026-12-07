# A person reviews the record

Bind this claimed visit with `jam pipeline review <root-run> <visit> --claim <claim> --json`. Share its catalog URL and wait with `jam pipeline review-watch <root-run> <visit> --json`. The catalog routes the exact record's verdict and returns the person's revision reason.

```flow
icon: review
iconColor: amber
inputs:
  run: The exact Jam attempt as subject:attempt.
  record: The exact record ID returned by the producing visit.
  step: The Jam step whose current record is reviewed.
outcomes:
  accepted: The person accepted the current record.
  revise: The person sent it back. Their words are the revision brief.
```
