# Generated mesh

Makes a 3D model from the approved turnaround views.

An agent makes one 3D model from the run's accepted turnaround with `jam-3d-model`, following `guide`.

Ask the route for the budget's `triangles.target` and, where it offers one, the unreduced mesh as well. Paid: open the job with `jam job open` first and settle it after. Inspect clay, textured, back and underside stills before accepting.

Record and self-review: `jam run record <run> mesh --file model=<glb> --job <job> --accept "<what you inspected>" --note "<route and settings>"`. Publish: `jam run publish <run> mesh --record <record> --json`, and pass its receipt to `jam pipeline done` with `--relation made`. Report `{"model": "<glb>"}`.

```flow
icon: cube
iconColor: teal
inputs:
  run: The exact Jam attempt as subject:attempt.
  guide: The guide section with this subject's craft notes, as a project path with its anchor.
```

```jam-record
id: mesh
title: Generated mesh
needs: ["turnaround"]
paid: true
produces: [{"role": "model", "kind": "model", "min": 1}]
```
