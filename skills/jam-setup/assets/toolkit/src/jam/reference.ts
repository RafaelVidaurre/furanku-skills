// The published contract of the toolkit, generated from its own definitions: JSON Schemas for
// every authored file, and the command reference from the command tree that `--help` prints.
import * as Command from "effect/cli/Command"
import * as CommandSpec from "effect/cli/CommandSpec"
import * as Option from "effect/Option"
import { publishedSchemas } from "../catalog/published.ts"
import { ClipSpec } from "./animation/clip.ts"
import { AudioUnit, LinesFile, SpeakersFile } from "./audio/schema.ts"
import { JamConfig, LocalConfig } from "./config/schema.ts"
import { Adapter, EngineInventory, EnginePreviews, Handoff, RECEIPTS } from "./engine/schema.ts"
import { Descriptor } from "./providers/schema.ts"
import { type Published, renderSchema } from "./published.ts"
import { Recipe } from "./recipes/schema.ts"
import { LandmarkFile } from "./rig/landmarks.ts"
import { Run } from "./runs/schema.ts"

export const PUBLISHED: ReadonlyArray<Published> = [
  { file: "jam.config.schema.json", schema: JamConfig },
  { file: "jam.local.schema.json", schema: LocalConfig },
  { file: "recipe.schema.json", schema: Recipe },
  { file: "provider.schema.json", schema: Descriptor },
  { file: "engine-adapter.schema.json", schema: Adapter },
  ...Object.entries(RECEIPTS).map(([command, schema]) => ({ file: `engine-${command}-receipt.schema.json`, schema })),
  { file: "engine-handoff.schema.json", schema: Handoff },
  { file: "engine-inventory.schema.json", schema: EngineInventory },
  { file: "engine-previews.schema.json", schema: EnginePreviews },
  { file: "landmarks.schema.json", schema: LandmarkFile },
  { file: "animation-clip.schema.json", schema: ClipSpec },
  { file: "run.schema.json", schema: Run },
  { file: "audio-unit.schema.json", schema: AudioUnit },
  { file: "audio-lines.schema.json", schema: LinesFile },
  { file: "audio-speakers.schema.json", schema: SpeakersFile },
  ...publishedSchemas
]

/** Every generated file, by its path inside the toolkit. */
export const renderSchemas = (): ReadonlyArray<{ readonly path: string; readonly text: string }> =>
  PUBLISHED.map((entry) => ({ path: `schemas/${entry.file}`, text: renderSchema(entry) }))

export const REFERENCE_PATH = "docs/cli.md"

const HEADER = `# jam command reference

Generated from the command definitions by \`jam schemas write\`; do not edit by hand. Every command also prints this with \`--help\`.

Run commands as \`node <toolkit>/jam.mjs <command>\` from anywhere inside the project (the toolkit folder is \`toolkit\` in \`jam.config.json\`, by default \`tools/jam\`). Paths are project-relative with forward slashes.

Every command accepts:

| Flag | Meaning |
|---|---|
| \`--root <folder>\` | Project folder (default: the nearest folder with \`jam.config.json\`, else the Git checkout) |
| \`--json\` | Print one JSON object on standard output instead of text |
| \`--help\` | Describe the command, its flags and one example |

A failure prints \`error:\` with the field and expected form and, when there is one, \`fix:\` with what to do; with \`--json\` it is \`{"error": {"code", "message", "fix"}}\` on standard error. The exit code is 2 for wrong input and 1 for anything else.

## Workflow pipelines

List starters with \`jam workflow templates\`. Use \`jam workflow add image-round\` to copy a chosen starter and its dependencies into the project. The authored graphs live under \`.overmaind/workflows/jam/\` and use shared steps in \`.overmaind/steps/jam/\`. Inspect the named starts and required inputs with \`jam pipeline show jam/<workflow> --json\`. To start an image round, use \`jam pipeline start jam/image-round --input '{"subject":"harbour-study","brief":"Compare two shoreline silhouettes"}' --json\`. The opening visit creates an exact Jam attempt. Its evidence contract is frozen from the expanded workflow. Preview it with \`jam run contract <workflow> --json\`.

Work the assigned visit and advance with \`jam pipeline done <root> <visit> --claim <claim>\`. To attach images and models, stage the exact candidate with \`jam run publish <subject:attempt> <step> --record <record-id> --json\`, then attach the returned receipt with \`--publication <receipt> --relation made|supplied\`. Return the exact record ID in the result. For a human review, \`jam pipeline review <root> <visit> --claim <claim>\` publishes the candidate and waits for the person's review in the overmaind viewer. The \`jam pipeline review-watch\` command it prints returns the next assignment after the person's verdict. The caller routes acceptance and revision.

If the candidate changed while the human-review visit was open, record the correction on the same attempt and step and run \`jam pipeline review-replace <root> <visit> --claim <claim> --record <new-record-id>\`. See [replacing a changed candidate](review.md#replace-a-changed-candidate-on-an-open-visit).

Supplied model, image and audio starts take their source and rights alongside the file. An entry that bypasses earlier stages records \`--source <origin> --source-evidence <path>\`. The graph queries the configured engine adapter and records skipped optional operations with a reason.

## Legacy recipe runs

Resume an existing workflow root with \`jam pipeline resume <root>\` or inspect a ledger with \`jam run next <subject>:<attempt>\`. A run without a workflow snapshot reads its original JSON recipe. Keep the project recipes and any generated Markdown those active roots use. To start a new ledger explicitly under JSON use \`jam run start <recipe> <subject> --legacy-recipe --brief <file>\`. The \`jam recipe\` commands and \`jam pipeline sync-results <root> --dry-run\` remain available for those generated graphs.

`

const flagLine = (flag: CommandSpec.Flag): string => {
  const value = flag.typeName === "boolean" ? "" : ` <${flag.metavar ?? flag.typeName}>`
  const repeat = flag.variadic !== undefined ? " (repeatable)" : ""
  return `| \`--${flag.name}${value}\`${repeat} | ${flag.required ? "**Required.** " : ""}${(flag.description ?? "").replaceAll("|", "\\|")} |`
}

const usage = (spec: CommandSpec.Spec): string =>
  [
    ...spec.path,
    ...spec.arguments.map((argument) => {
      const name = argument.variadic !== undefined ? `${argument.name}...` : argument.name
      return argument.required ? `<${name}>` : `[<${name}>]`
    }),
    ...(spec.flags.some((flag) => flag.scope._tag === "Local") ? ["[flags]"] : [])
  ].join(" ")

const section = (root: Command.Command.Any, path: ReadonlyArray<string>, out: Array<string>): void => {
  const spec = Option.getOrUndefined(CommandSpec.resolve(root, path))
  if (spec === undefined || spec.unlisted) return
  const listed = spec.subcommands.filter((sub) => !sub.unlisted)
  if (path.length > 1) {
    out.push("", `${"#".repeat(Math.min(path.length, 3))} ${path.slice(1).join(" ")}`, "", spec.description ?? "")
    if (listed.length === 0) {
      out.push("", "```", usage(spec), "```")
      const described = spec.arguments.filter((argument) => argument.description !== undefined)
      if (described.length > 0) out.push("", "| Argument | Meaning |", "|---|---|", ...described.map((argument) => `| \`${argument.name}\` | ${(argument.description ?? "").replaceAll("|", "\\|")} |`))
      const flags = spec.flags.filter((flag) => flag.scope._tag === "Local" && !flag.hidden)
      if (flags.length > 0) out.push("", "| Flag | Meaning |", "|---|---|", ...flags.map(flagLine))
      for (const example of spec.examples) out.push("", "Example:", "", "```", example.command, "```")
    }
  }
  for (const sub of listed) section(root, [...path, sub.name], out)
}

/** The command reference for a set of top-level commands, as Markdown. */
export const renderReference = (commands: ReadonlyArray<Command.Command.Any>): string => {
  const root = Command.make("jam").pipe(Command.withSubcommands(commands as [Command.Command.Any]))
  const out: Array<string> = [HEADER, "## Commands"]
  const spec = Option.getOrUndefined(CommandSpec.resolve(root, ["jam"]))
  out.push("", "| Command | What it is for |", "|---|---|", ...(spec?.subcommands ?? []).filter((sub) => !sub.unlisted).map((sub) => `| \`jam ${sub.name}\` | ${(sub.description ?? "").split(". ")[0]!.replace(/\.$/, "")} |`))
  section(root, ["jam"], out)
  return `${out.join("\n")}\n`
}
