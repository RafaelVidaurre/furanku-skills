# Image round

A set of images that answers one visual question, such as a style direction or a design study, and the direction the person chooses from them. The images and the choice stay on record as reference.

```flow
icon: image
iconColor: violet
categories: [Art, Images]
inputs:
  subject: The round's id, such as harbour-style-2. It names the Jam run.
  brief: The round's question, what stays fixed and who decided it, what varies, the route and the number of images.
outputs:
  choice: $last
```

```jam-workflow
deliverable: false
```

## Open the run

```flow
id: open
use: ../../steps/jam/open-run.md
with:
  workflow: image-round
  subject: $input.subject
  brief: $input.brief
  budget: null
  from: null
```

## Make or gather the images

```flow
id: images
with:
  run: $first.run
  brief: $input.brief
```

An agent makes the number of images `brief` asks for on its route, or gathers supplied and found images, following `jam-style` and `tools/jam/docs/style-exploration.md#a-round`.

```jam-record
id: concept
title: Round images
paid: true
produces: [{"role": "concept", "kind": "image", "min": 1}]
review: human
```

Paid routes go through `jam job open`. When the person sent the last round back, work from their reason. Inspect every image before showing it. Record: `jam run record <run> concept --file <png> --evidence prompts=<md> --note "<the question, what varies, and: name the direction you choose when you accept, or say what should change>" --tool "<tool used>"`, one `--file` per image, with `--tool` for local work or `--job` for a paid result. Publish it with `jam run publish <run> concept --record <record> --json` and complete this visit with `--publication <receipt> --relation made`. Report `{"record": "<record>"}`.

## The person chooses

```flow
id: choose
use: ../../steps/jam/review-person.md
with:
  run: $first.run
  step: concept
  record: $last.record
```

| Outcome | Next step |
| --- | --- |
| accepted | [Record the direction](#direction) |
| revise | [Make or gather the images](#images) |

## Record the direction

```flow
id: direction
with:
  run: $first.run
  verdict: $last
```

An agent writes down the direction the person chose from their words in `verdict.reason` and the images of that record.

Ask the person to clarify a choice they left open. Report `{"chosen": [...], "rejected": [...], "words": "<their words>"}`.
