# Reviews: what is decided vs what shows it (2026-12-08)

Owner, 2026-12-08: "I should NOT need to approve every different image/video/screenshot of THE SAME THING. The app needs a clearer way to discriminate what things are showcasing a reviewable thing, vs what are the things being reviewed."

## What happens today

The catalog already separates **parts** (decided) from **views** (shown, never decided) inside one item. But the item is the only way to group views under a heading with their own words, and every item is a decision. So agents split one change into an item per place, angle or zoom level, and each item silently becomes something to approve.

From the 30 most recent ue-mmo reviews:

| Review | Items | What it really asked |
| --- | --- | --- |
| Border land as walkable map | 9 (one per place) | one change |
| Town roof, barrel tiles in 3D | 5 (sizes, pieces, gables) | one: "approve the roof pieces at both sizes" |
| Held sword rebuilt | 3-4 (3D, in hand, grip, close-ups) | one sword |
| Edge Pattern walls cut terrain | 3 (outside, inside, cut away) | one change |
| Town roofs: painted relief | 4 (two pieces, dusk, night) | one: "keep on all 232 roof pieces" |
| Metal on crypt and town props | 11 (one per prop) | legitimately 11 (different props) |

What produces the splits:

1. **The model has no view groups.** The only way to show "At the gate: three shots and a sentence" is a whole item.
2. **ue-mmo's review adapter** (`packages/content-catalog-ue-mmo`, `ue-mmo.review.submit`) turns every `subjects[]` entry of a `review.json` into its own item, and `tools/unreal/unreal.mjs location` writes one subject per place of a batch. It also never passes `ask`.
3. **Workflow request-review** decides every recorded file of a step separately: a turnaround's front, side, back and three-quarter views are four approvals.
4. **Guidance** says "several angles of one thing are views of one part" but gives agents no tool for organising many views, and nothing checks it.

## Design

### One rule

An **item is one thing the person decides** (its subject). Everything that shows it (angles, places, before/after, lighting, close-ups, a clip) is a **view** of that item, never an item of its own. Different subjects (eleven different props) stay different items.

### Model and tool (`review.submit`)

- **View groups.** A capture or view takes `group` ("At the gate (100,16,1)"). An item may list `groups: [{ "title", "text"? }]` to order them and give each a short Markdown note (at most 1000 characters). Groups are headings in the item's gallery; they are never decided. Everything an agent used to split into items now fits in one item.
- **Refusals that catch a split** (each with a `fix` naming groups):
  - two items with the **same target**;
  - the **same file** (same bytes, not counting a `before` side) shown in two items;
  - a submission with **several items** where an item has neither a `target` nor `decide`: with several items each must name what it decides, so "At the gate" can no longer become a decision by accident. A labelled `decide` ("Keep the club rebuild") still allows many real subjects in one submission.
  - a submission with several items and no `ask`.
- Existing reviews and decisions read unchanged.

### Workflow reviews (`jam run request-review`)

Files of one recorded role are **one decision**, each file a view of it: a turnaround's five views are one "View" decision with five views. A role with several candidates (concepts) becomes a **pick one** item, not separate approvals.

### Review page

- The item list is headed **"To decide (N)"**; each row says what is decided and how many views show it ("Border land · 14 views").
- The item page shows its views as a **gallery of thumbnails under group headings**, labelled "Views: shown to help you judge, not decided". The stage shows the selected view; arrows still step through all views.
- The decision panel starts with **"You decide:"** and the decided label(s). An item with one decision shows one Approve / Changes / Reject; the per-part list appears only when there really are several things.
- The overview lists the decisions, not the shots.

### Guidance

- `jam-catalog` Reviews section rewritten around subject vs view: count the decisions first (they are what `ask` names), make one item per decision, put every shot of it in that item, grouped. The refusals are the backstop.
- `jam-recipe`/review docs: one decision per produced role.

### ue-mmo (its own change, after the release)

The adapter maps `subjects` to groups of one item when the review is one change (a location batch), passes `ask`, and only makes separate items for separate subjects. I will hand that to the ue-mmo Commander with the release.

## Tests

Refusal cases (same target, same file, undeclared decisions, no ask); groups frozen and returned by `review.get`; a turnaround workflow step submits one decision with five views; concepts submit as pick-one; browser test: grouped gallery with thumbnails, "To decide" count, one-decision panel.
