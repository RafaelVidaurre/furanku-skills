# 2D image round, not delivered

A set of images that answers one visual question, such as a style direction or a design study, kept on record with the person's choice. Nothing is delivered and the images are not content.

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

Report the exact record ID as `{"record":"<records[0].record>"}`.

```jam-record
id: concept
title: Concept image
paid: true
produces: [{"role": "concept", "kind": "image", "min": 1}]
review: human
```

Ask the reviewer to name their chosen direction in the acceptance comment or request a revision with what should change. An agent makes the number of images `brief` asks for on its route, or gathers supplied and found images, following `jam-style` and `tools/jam/docs/style-exploration.md#a-round`.

Paid routes go through `jam job open`. Inspect every image before showing it. Record: `jam run record <run> concept --file <png> --evidence prompts=<md> --note "<the question and what varies>" --tool "<tool used>"`, one `--file` per image, with `--tool` for local work or `--job` for a paid result.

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

Use the reviewer's words in `verdict.reason` and the images in that submission to report `{"chosen":[...],"rejected":[...],"words":"<their words>"}`. Ask the reviewer to clarify any selection they left open.
