# A project's content in the catalog

The catalog takes its content from the project itself:
- the game engine's content, through the built-in `engine` plugin;
- what only the project knows, through a project plugin under `jam/catalog/`. That covers archetypes, data outside the engine (server definitions, loot tables), references the engine cannot see, and the project's own inspectors.

Do the steps in order. Stop after step 1 when the person only needs to see the engine's content.

## The page's layout

Each part of the page has one job; steps 3 and 4 fill them.

| Part | Its job | Comes from |
| --- | --- | --- |
| Top bar | **Content** for authored units and collections, **Assets** for source files and build products. The header searches the open library. | Each plugin scope's `library`, and the catalog's file inventory |
| Sidebar | Switches scopes within the open library and breaks down its current scope by **type**, then by top-level **category**. The **Files** view is under Assets. | Scopes, types and categories |
| Filters above the list | Narrow the open type by its fields (rarity, status, class); shown once the list holds only types that have the field, such as after picking the type in the sidebar | Fields with `filter: true` |
| Collections and tags | Sets and labels that cut across types | Collections, tags |

- **Classify units by what they represent.** A type's `scope` places its units in a project-defined group. By default `main` is in Content and `material` is in Assets. For a custom group, declare `library: "assets"` if its units represent files or derived products. Link authored units to their products with a relation.
- **A category files units by the game's own grouping** (biome, faction, act, tier). The type is already the first breakdown, so a category never repeats it (`Crypt/Undead`, not `Enemies/Undead`).
- **Gameplay first, internals out of the way.** A unit's page leads with what a game designer works with: stats and tuning numbers (health, damage, speed, cost, cooldown, drop rate), rules and behaviour (who drops it, what it unlocks), and the game's own text. Read those values from where the game defines them (stat tables, specs, data files) and return each as its own field, labelled with the word the game or its designers use ("Rarity", "Lost on death"), never the code's identifier (`purchase_wallet_scope`, `at_risk`), with enum numbers and code constants turned into the names the game shows; `kind: "number"` and a `unit` for numbers, `group` to keep related stats together. A value whose meaning the data does not settle is left out and asked about. Flags that track production rather than play (implementation or readiness status, work-in-progress markers, debug labels) are not gameplay data: leave them out unless the person asks for them.
- **How the unit is stored is `technical: true`.** Source paths, resource and engine ids, classes, scenes and display resources, references between files: the page shows them only under the unit's collapsed Technical details, small, and never on cards. An attribute the type does not declare lands there too, so declare every field a designer should see. Where a unit is defined is already its `sources`; it needs no field of its own.
- **A filter is a question a person asks of one type.** Give `filter: true` only to a field whose values split that type's units into groups someone browses ("Complete or Broken"); never to provenance, free text, or a field with one value across the type.
- **Every card of a type shows the same kind of picture.** The type's `thumb` names one role, and the source fills it by one rule for every unit: what shows the unit itself as the game presents it (its icon or portrait when the game has one, else its main animation as a `sheet`, else one still, `crop`ped from an atlas when it lives in one). A whole sprite sheet, a scene's background or a picture of something else is never a card. `thumb` may list roles in order of preference (the engine's preview, else the file it was imported from): the card shows the first the unit has. A unit none of them serves has no picture, and the rule's source is fixed; it is never filled with a picture of another kind. Keep backgrounds transparent, and set `display.pixelArt` for pixel art.
- **Pictures come from files the catalog reads and from `jam engine previews`.** A source in a format neither reads stays without a picture and is listed for the person. Never launch an application yourself (an image editor, the engine's editor) to convert media for the catalog: macOS registers each app started that way as a background item, and the person has not asked for it. `jam engine previews` is the one command that may start the engine, for an adapter that needs it.

`jam catalog doctor` reports inconsistent cards under `display`, filters no unit of the type fills under `filters`, and gameplay fields that hold paths or engine addresses under `fields`.

When the project declares which assets belong in its catalog, its `jam` plugin can use `{ "plugin": "jam", "options": { "includeRuns": false } }`. This keeps media measurements and doctor checks available. By default, the plugin shows outputs from deliverable runs. Keep process images, QA renders and reports in the run record with `--evidence`. The catalog also treats the `evidence` role and `deformation` pose checks alongside a model as supporting files. These uses add no library entries. A file used separately as an output or declared by a project plugin still appears in that role.

## 1. The engine's content

1. Check that `jam engine show` lists `inventory` among the commands the adapter runs. Without it, install a full adapter for the engine (the `jam-engine` skill).
2. Run `jam engine inventory`. It prints how many files it read and how many it could not. For each file it could not read, follow the adapter's guide: `jam engine docs inventory`. That guide also covers projects whose content folder is not where the adapter expects it.
3. Add the plugin to `plugins` in `catalog.config.json` (a project without one: `jam catalog init --plugin engine`):

```json
{ "plugin": "engine", "options": { "types": { "/Script/MyGame.ItemDefinition": { "type": "item", "label": "Item" } }, "exclude": ["Content/Developers/**"], "filter": ["Rarity"] } }
```

| Option | Meaning | Default |
| --- | --- | --- |
| `types` | Unit type and label per engine class | `engine-<class>`, labelled with the class name |
| `exclude` | Project path patterns to leave out (`*` within a folder, `**` any depth) | none |
| `filter` | Engine metadata keys to offer as search filters | none |
| `scope` | The page section the units appear in. Set it when the project registers its own sections | `material` |
| `importWith` | The project's own action for putting content into the engine, when it builds that content itself rather than importing file by file; `engine.import` then refuses and names it | none |
| `currentPreviewsOnly` | Hide a generated preview or animation as soon as its source or any recorded input changes. Regenerate it with `jam engine previews`. | `false` |
| `matchSourcesByMd5` | When the path the engine stored for a source file does not resolve (it imported from a temporary folder or another checkout), find the file among the catalog's media by the MD5 the engine stored. The first run hashes the media under the asset roots; each file version is hashed once per machine | `false` |

**What each unit holds.** Each engine file the adapter could read becomes the unit `engine:<engine id>`, for example `engine:/Game/Props/SM_Crate`. It sits under **Assets** in the `material` scope. Steps 2 to 4 set up the authored content and its relations to those products. Its attributes:
- `class`, `engineId`, `file` and `saved`;
- the engine's metadata, one attribute per key (`Triangles`, `ParentClass`, …);
- `uses`: the engine units it references, which the page shows as "Uses" and "Used by";
- `modules`: the code modules it needs;
- `external`: references outside the project;
- `names`: searchable names such as gameplay tags;
- `sourceFiles`: the files it was imported from, each with `stored`, `path` (only when the file is in this checkout) and `md5`. Source files the catalog can show also appear in its `source` role; the folders of those in the checkout count as media folders. When one file is the source of several assets (a model whose import made a mesh, its materials and their textures), it is the `source` of the asset that uses the others, and the parts it uses list it under `importedWith`, which is never their card.
- `preview`: how its engine preview was made, that the preview is from an earlier version of the file, or why it has none (below).
- **property values**, for the classes the adapter is told to read and their subclasses (`jam engine docs inventory` says how). Each property is an attribute under "Properties". A reference becomes the unit it names, so a data asset shows the meshes, icons or sounds it holds. `fieldsSource` says what the values are: `file`, what the file itself sets (a property left at its class default is absent), or `engine`, effective values with defaults included, after `engine.refresh` with `engine: true`;
- `components`: the classes of the components the asset holds, inherited ones included, for filters and archetype rules ("has a WeaponComponent"); `componentValues` holds each component's name, class and values.

The inventory runs again only when an engine file changes. To read everything again, run `jam catalog run engine.refresh --input '{"full":true}'`.

**Previews.** Engine files are binary, so a unit shows nothing until the adapter makes previews: `jam engine previews`, or the catalog action `engine.previews` (input `full`, `engine`, `only`, `limit`, as the command's flags). Each unit then gets an image, a GLB model, a sound or a video in its `preview` role, which is also its thumbnail, and an asset that holds sprite animations gets each one in its `animation` role, playing; `jam engine docs previews` says what each class gets. Making them may start the engine and take minutes, so it is never done on page load; run it again after engine files change, and it makes only those of the changed files. Until then the unit keeps its old preview and its `preview` attribute says it is from an earlier version. The previews folder (`.engine/previews` in the scratch root) is machine-local and is a media folder of the catalog.

To put files into the engine from the catalog, run `engine.import` with a unit, whose linked model, image or audio files are imported, or with `files`. It also needs the adapter's `kind`, and a `destination` when the adapter has no default. For example: `jam catalog run engine.import --actor-kind agent --actor-name <you> --request-id <id> --input '{"unit":"kit/barrel","kind":"static"}'`. The new assets appear as engine units. A project whose engine content is generated from its own data, and not imported file by file, adds its own action that runs that build and names it in `importWith`.

Done when `jam catalog run summary` counts the engine's units, `jam catalog run problems` has nothing from the engine, and `unit.get` of one asset shows what it uses, what uses it and, after `jam engine previews`, its preview link.

## 2. Where each kind of content is defined

Write a table, one row per kind of content the person works with: items, creatures, levels, sounds, loot tables, and so on. Ask the person which kinds matter rather than inferring the list. For each row, find:
- **the source of truth**, meaning where the content is authored: the engine's assets, data files (JSON, YAML, CSV, DataTables), server code and its schemas, or scripts;
- what identifies one entry (an id, a path, an engine id);
- what it references, and where those references are written;
- which engine assets show it.

Engine assets can be build products of data upstream: a project may import its art from its own data folder with a script. When they are, the upstream data is the source of truth, and the engine units are what it produced.

Done when every row names one source of truth and the person has confirmed the list of kinds.

## 3. Units, types and archetypes

- **Units.** A unit is one thing a person looks up or reviews, wherever it is defined. A kind whose truth is in the engine uses the engine units, retyped and moved to the content (the `main` scope, "Content") in step 4. A kind whose truth is elsewhere (server data, data files) gets its own units from a project source, in the content. Those units link to the engine units that show them (`engine:<engine id>`) with a relation, so one page shows an item's data and its engine assets together. Content split across places, such as an item defined on the server whose mesh and icon live in the engine, is one unit with relations, not one unit per place.
- **Archetypes.** For each archetype (Weapon, Consumable, Boss…), write the rule that decides it and the fact it reads. Prefer, in this order:
  1. the class or parent class (`class`, `ParentClass`);
  2. the components, facets or property values the data declares;
  3. gameplay tags (`names`);
  4. folder conventions, as the last resort.

  A rule that no fact in the data can decide is a question for the person, not a guess. A rule also says what it leaves out: shared bases, summons and projectiles spawned by another unit, allies, disabled and test entries are not units of the archetype when the game's data marks them so. Check the project's glossary for the archetype names, because a word may already mean something else there.

Done when every archetype has a rule whose fact you have seen in the data.

## 4. The project plugin

Create `jam/catalog/<project>.ts` and list it in `plugins` after `engine`. The contract is `tools/jam/src/catalog/README.md` (section "Plugins"), and `tools/jam/examples/plugins/storybook.ts` uses every extension point. Use only the pieces the table and the rules of steps 2 and 3 call for:

| The project has | Plugin piece |
| --- | --- |
| Kinds of content (characters, items, effects) | a type each, with a `plural` for lists, in the Content section ([The page's layout](#the-pages-layout)) |
| Content outside the engine | a source that reads its files and returns units, listing those files as `inputs` |
| Archetypes of engine assets | `enrich`: retype or categorise `engine:` units by the rule's fact |
| References in data or code that the engine cannot see | a relation whose `from(unit)` returns the unit ids an attribute names |
| Still images cut from an atlas | a `crop: [x, y, width, height]` on each link to the source image. Reviews cover the chosen region and original image bytes. |
| Sprites kept as Aseprite files (only projects that use Aseprite) | a link to the `.aseprite` file itself in a role whose `mediaKinds` include `aseprite`, with `meta.tag` naming the animation the card shows and `meta.excludeLayers` (a regular expression) leaving out the layers the game never draws, as the project's importer does (`tools/jam/src/catalog/README.md`, "Sprite sheets"). No export step |
| Animations cut from sprite sheets, with their frame layout and speed in data, code or file names | a `sheet` on each link to the sheet image (`tools/jam/src/catalog/README.md`, "Sprite sheets"): the page plays it, and reviews cover its timing |
| A view the generic page lacks: loot odds, a creature's drops, lighting | an inspector or panel: a browser module declared under `browserModules` |
| Work a person or agent starts from the catalog | an action named `<plugin>.<operation>` |

For example, an `enrich` that makes engine assets of one class into weapons, part of the project's main content. The new type starts from the engine type, so it keeps its field labels and its "Imported from" role:

```ts
import { definePlugin } from "../../tools/jam/catalog-plugin.ts"

const WEAPON = "/Script/MyGame.WeaponDefinition"
export default definePlugin({
  name: "my-game",
  enrich: (merged) => {
    const weapons = merged.units.filter((unit) => unit.id.startsWith("engine:") && unit.attrs?.["class"] === WEAPON)
    if (weapons.length === 0) return
    return {
      types: { weapon: { ...merged.types[weapons[0]!.type], label: "Weapon", scope: "main" } },
      units: Object.fromEntries(weapons.map((unit) => [unit.id, { type: "weapon", category: "Items/Weapons" }]))
    }
  }
})
```

Done when each row of step 2 and each archetype of step 3 is covered by a source, an enrich rule or a relation, or by nothing because the engine units already show it.

### Use the project's build or export inventory

Use `defineSourceInventory` when the project's build or export process defines which files belong in Source material. Give it a map keyed by project-relative file paths. Each file can name its build `targets` and the paths it `uses`.

```ts
import { definePlugin, defineSource, defineSourceInventory, type SourceInventoryFile } from "../../tools/jam/catalog-plugin.ts"

const inventory = defineSourceInventory()

export default definePlugin({
  name: "build-files",
  sources: [defineSource({
    name: "inventory",
    inputs: () => ["exported-files.json"],
    load: async (context) => {
      const files = await context.files.readJson("exported-files.json") as Record<string, SourceInventoryFile>
      return inventory.source(files)
    }
  })],
  enrich: (merged) => inventory.project(merged).patch,
  relations: inventory.relations
})
```

If the project uses `engine`, list the project plugin after it. Listed files keep the engine's id, type, and metadata when the project paths match exactly. If several engine rows share a path, the first id in lexical order represents the file. A listed file with no engine row gets a `source:<path>` entry. Engine rows outside the list are removed. Leave out the inventory output when the project cannot provide it. An explicitly empty inventory selects zero files.

Build targets appear as a filter where they are supplied. Supplied dependencies replace the engine's dependency edges for that file, and `uses: []` clears them. When `uses` is omitted, the catalog keeps the adapter's dependencies to surviving entries and its external references. The `Uses` and `Used by` relations also work with a project inventory alone.

The `Source files` relation links content to inventory entries through each unit's `sources` and linked asset paths. To add paths from link metadata, pass `linkSourcePaths(link)` to `defineSourceInventory`. In a source that already produces content, merge the inventory's `types` and append its `units` to the source's output.

## 5. Check the result

- `jam catalog run problems` is empty, `jam catalog doctor` passes, and each of its `display` notes is fixed or explained to the person.
- For one unit of every type and archetype, `jam catalog run unit.get --input '{"id":"<unit>"}'` shows the type, the attributes the rule used, and the relations you expect in both directions, and `jam catalog capture --target unit:<id> --part <thumb role> --out <scratch>/<type>.png` shows that unit itself. Open the image.
- Each new inspector or panel is checked by capturing it: `jam catalog capture --target unit:<id> --part inspector:<key> --out <scratch>/<key>.png`. Open the image.
- `jam catalog run summary` answers within a couple of seconds on the full project. A source that rereads everything on every call shows up here.

Done when all four hold. Tell the person which types, archetypes and relations now exist, and which kinds from step 2 are still not covered.
