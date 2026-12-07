# Concept image for a 3D run

Make the concept image of a 3D Jam run from its brief, or record one the person supplies, until a person accepts it.

```flow
internal: true
icon: image
iconColor: violet
categories: [Art, 3D]
inputs:
  run: The exact Jam attempt as subject:attempt.
  guide: The guide section for this concept, as a project path with its anchor.
  image: Project path of the concept image the person supplies.
  source: Who made the supplied image and why the project may use it.
starts:
  brief:
    at: make
    inputs: [run, guide]
    description: Make the concept from the brief
  image:
    at: supplied
    inputs: [run, guide, image, source]
    description: Use a supplied concept image
outputs:
  concept: $last
```

```jam-record
id: concept
title: Concept image
paid: true
produces: [{"role": "concept", "kind": "image", "min": 1}]
review: human
```

## Make the concept image

```flow
id: make
with:
  run: $input.run
  guide: $input.guide
```

Report the recorded candidate as `{"record":"<records[0].record>"}`.

An agent makes one concept image from the run's brief with `jam-concept`, following `guide`.

Paid: open the job with `jam job open` before submitting; settle it with `jam job done` or `jam job failed`. When the person sent it back, work from their words.

Record: `jam run record <run> concept --file concept=<png> --job <job> --note "<what was asked for>"`. Publish: `jam run publish <run> concept --record <record> --json`, and pass its receipt to `jam pipeline done` with `--relation made`.

| Outcome | Next step |
| --- | --- |
| done | [Review the concept](#review) |

## Record the supplied concept image

```flow
id: supplied
with:
  run: $input.run
  image: $input.image
  source: $input.source
```

Report the recorded candidate as `{"record":"<records[0].record>"}`.

An agent records `image` as the run's concept; nothing is generated.

Write an origin note naming `source`, then `jam run record <run> concept --file concept=<image> --source "<source>" --source-evidence <note> --note "Supplied by the person"`. Publish it with `--relation supplied`.

## Review the concept

```flow
id: review
use: ../../steps/jam/review-person.md
with:
  record: $last.record
  run: $input.run
  step: concept
```

| Outcome | Next step |
| --- | --- |
| accepted | [end](#end) |
| revise | [Make the concept image](#make) |
