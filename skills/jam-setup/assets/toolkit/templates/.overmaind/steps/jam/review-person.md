# A person reviews the record

A person accepts a Jam record or sends it back with their reasons.

An agent asks for the review of `record`, the current record of `step`, with `jam pipeline review <root-run> <visit> --claim <claim> --json`, tells the person it waits in the overmaind viewer, and waits with the `jam pipeline review-watch` command it prints. The person gives the record one verdict; each published file is a view of it. Jam records their verdicts and finishes the visit with `{"run", "record", "submission", "decision", "reason"}`; `reason` holds the person's words.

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
