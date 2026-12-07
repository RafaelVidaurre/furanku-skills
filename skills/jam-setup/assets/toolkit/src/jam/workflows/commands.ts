import * as Argument from "effect/cli/Argument"
import * as Command from "effect/cli/Command"
import * as Effect from "effect/Effect"
import { basename, posix } from "node:path"
import type { Library } from "overmaind/dist/markdown.js"
import { Output } from "../../kernel/cli.ts"
import { attempt, attemptPromise, fail } from "../../kernel/errors.ts"
import { ProjectFiles } from "../../kernel/ProjectFiles.ts"
import { described } from "../cliSupport.ts"
import { Toolkit } from "../Toolkit.ts"

const templateLibrary = Effect.gen(function*() {
  const toolkit = yield* Toolkit
  const { Library } = yield* attemptPromise("load the workflow reader", () => import("overmaind/dist/markdown.js"))
  const library = new Library(toolkit.path("templates"))
  const paths = yield* attempt("find Jam workflow templates", () => library.files())
  return { library, toolkit, paths: new Map(paths.map(path => [basename(path, ".md"), path])) }
})

const templates = Command.make("templates", {}, () => Effect.gen(function*() {
  const { library, paths } = yield* templateLibrary
  const entries = yield* attempt("read Jam workflow templates", () => [...paths].map(([name, path]) => {
    const definition = library.load(path)
    return { name, title: definition.title, internal: definition.internal === true }
  }))
  yield* (yield* Output).emit({ templates: entries }, entries.map(({ name, title, internal }) =>
    `${name}  ${title}${internal ? " (shared workflow)" : ""}`).join("\n"))
})).pipe(described("List available Jam workflow templates. Browse project workflows with jam pipeline list.", "jam workflow templates"))

/** Visit dependencies before callers so a retry can safely reuse files already created. */
function templatePaths(library: Library, root: string): Set<string> {
  const graph = library.graph(root)
  const paths = new Set<string>()
  const visit = (path: string) => {
    if (paths.has(path)) return
    for (const step of graph[path]!.steps) {
      const shared = library.sharedStep(path, step.id)
      if (shared) paths.add(shared)
      if (step.call) visit(step.call)
      for (const branch of Object.values(step.fork ?? {})) visit(branch.call)
    }
    paths.add(path)
  }
  visit(root)
  return paths
}

const add = Command.make("add", {
  names: Argument.String("template").pipe(Argument.withDescription("Workflow template names from jam workflow templates"), Argument.variadic({ min: 1 }))
}, ({ names }) => Effect.gen(function*() {
  const { library, toolkit, paths } = yield* templateLibrary
  const files = yield* ProjectFiles
  const launcher = yield* files.relative(toolkit.path("jam.mjs"))
  const toolkitDir = posix.dirname(launcher)
  const requested = new Set<string>()
  for (const name of names) {
    const path = paths.get(name)
    if (path === undefined) return yield* fail("not_found", `unknown workflow template ${JSON.stringify(name)}`, { fix: "jam workflow templates lists the names you can add" })
    requested.add(path)
  }

  const noFollow = { noFollow: true }
  const planned = new Set<string>()
  for (const path of requested) {
    if ((yield* files.stat(path, noFollow)) !== null) planned.add(path)
    else for (const dependency of yield* attempt(`read dependencies for ${path}`, () => templatePaths(library, path))) planned.add(dependency)
  }

  const added: string[] = []
  const preserved: string[] = []
  const pending = new Map<string, string>()
  for (const path of planned) {
    const current = yield* files.stat(path, noFollow)
    if (current?.kind === "file") preserved.push(path)
    else if (current !== null) return yield* fail("conflict", `${path} already exists and is not a file`)
    else {
      const source = yield* toolkit.readText(`templates/${path}`)
      pending.set(path, source
        .replaceAll("tools/jam/jam.mjs,", () => JSON.stringify(launcher) + ",")
        .replaceAll(/^( +guide: )tools\/jam\/(.+)$/gm, (_, key, tail) => key + JSON.stringify(`${toolkitDir}/${tail}`))
        .replaceAll("`tools/jam/", () => "`" + toolkitDir + "/"))
    }
  }
  for (const [path, text] of pending) {
    const created = yield* files.createText(path, text, noFollow)
    if (created) added.push(path)
    else preserved.push(path)
  }

  yield* (yield* Output).emit({ added, preserved }, [
    ...added.map(path => `Added ${path}`),
    ...preserved.map(path => `Kept ${path}`),
    "Edit the files in .overmaind/ and check them with jam pipeline validate."
  ].join("\n"))
})).pipe(described("Copy selected templates and their dependencies into editable project Markdown. Existing files are kept.", "jam workflow add 3d-prop sound-effect"))

export const workflow = Command.make("workflow").pipe(
  Command.withDescription("Choose Jam templates to add to your project"),
  Command.withSubcommands([templates, add])
)
