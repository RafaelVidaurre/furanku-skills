# A person reviews the record

A person accepts a Jam record or sends it back with their reasons.

An agent binds this claimed visit to `record`, the current record of `step`, with `jam pipeline review <root-run> <visit> --claim <claim> --json`, gives the person the catalog URL it prints, and waits with `jam pipeline review-watch <root-run> <visit> --json`. The catalog completes the visit with `{"run", "record", "submission", "decision", "reason"}`; `reason` holds the person's words.

```flow
icon: review
iconColor: amber
inputs:
  run: The exact Jam attempt as subject:attempt.
  record: The exact record ID to review.
  step: The Jam step whose record is reviewed.
outcomes:
  accepted: The person accepted the record.
  revise: The person sent it back. Their reason is the revision brief.
```
