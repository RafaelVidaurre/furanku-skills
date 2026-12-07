# Provider connectivity test

One paid job that proves a provider answers from this machine, within the project's spending caps. Its output is kept as test evidence about the provider.

```flow
icon: bug
iconColor: gray
categories: [Diagnostics]
inputs:
  subject: The test's id, such as mesh-provider-test-1. It names the Jam run.
  provider: Provider id from `jam provider list`.
  operation: The cheapest operation the provider's guide names that returns a result.
  authorized: Who approved this spending, when, in their words.
outputs:
  result: $last
```

```jam-workflow
deliverable: false
```

## Open the run

```flow
id: open
use: ../../steps/jam/open-run.md
with:
  workflow: provider-test
  subject: $input.subject
  brief: $input.operation
  budget: null
  from: null
```

## Probe the provider

```flow
id: probe
with:
  provider: $input.provider
outcomes:
  ready: Installed, signed in and reachable.
  not-ready: The probe or balance read names what is missing.
```

An agent reads, free of charge, whether `provider` is installed, signed in and reachable: `jam provider probe <provider> --json`, then `jam provider balance <provider>`.

Report `not-ready` with the probe's own words for anything missing or unknown.

| Outcome | Next step |
| --- | --- |
| ready | [Submit one job](#job) |
| not-ready | [end](#end) |

## Submit one job

```flow
id: job
with:
  run: $first.run
  provider: $input.provider
  operation: $input.operation
  authorized: $input.authorized
outcomes:
  succeeded: The provider returned a result and the job is settled as done.
  failed: The provider refused or failed the job; it is settled as failed.
```

An agent opens exactly one job, submits it and settles it from the provider's own records.

1. `jam job open <run> test --provider <provider> --operation "<operation>" --estimate <n> --price-source "<source of estimate>" --request <file> --authorized "<authorized>"`
2. Submit the request; then `jam job submitted <run> <job> --provider-job <id>`. While it runs, mark this visit with `jam pipeline wait <root> <visit> --claim <claim> --processing --reason "<provider job>"`.
3. `jam job done <run> <job> --actual <charge> --evidence <provider task id>`, or `jam job failed` with the provider's words.

Report `{"job": "<job>"}` with the outcome.

| Outcome | Next step |
| --- | --- |
| succeeded | [Record the provider's response](#record) |
| failed | [end](#end) |

## Record the provider's response

```flow
id: record
with:
  run: $first.run
  job: $last.job
```

```jam-record
id: test
title: One provider job
paid: true
maxJobs: 1
review: none
produces: [{"kind": "any", "role": "response", "min": 1}]
checks: ["provider-diagnostic"]
```

An agent records what the provider returned as the test's evidence, citing `job`: `jam run record <run> test --job <job> --file response=<file> --note "<operation and what came back>"`.

Done when `jam run status <run>` shows the record with that job.
