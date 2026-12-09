// Publish only the outputs the workflow viewer can show (images, models, sound, video) that an exact Jam record names and authenticates.
import * as fs from "node:fs/promises"
import { constants } from "node:fs"
import { createHash } from "node:crypto"
import { extname, join } from "node:path"
import * as Effect from "effect/Effect"
import { attempt, attemptPromise, fail } from "../../kernel/errors.ts"
import { isRecord } from "../../kernel/hash.ts"
import { Process } from "../../kernel/Process.ts"
import { ProjectFiles } from "../../kernel/ProjectFiles.ts"
import type { JamConfig } from "../config/schema.ts"
import type { ResolvedStep } from "../recipes/schema.ts"
import { Toolkit } from "../Toolkit.ts"
import { embeddedTextureMaps, stageViews, visualStage } from "./stageVisuals.ts"
import type { RunContext } from "./Runs.ts"
import { runKey, type StepRecord } from "./schema.ts"

const REGISTRY = ".overmaind/extensions.json"
const exportRoot = (config: JamConfig) => config.roots.scratch + "/.workflow-exports"
const safe = { noFollow: true } as const

/** Creating a recipe workflow opts its project into Jam visit results. Keep other tools' settings. */
export const enablePublications = (project: JamConfig) => Effect.scoped(Effect.gen(function*() {
  const files = yield* ProjectFiles
  yield* files.makeDirectory(".overmaind")
  yield* files.lock(REGISTRY + ".lock")
  const config = (yield* files.exists(REGISTRY)) ? yield* files.readJson(REGISTRY, safe) : { version: 1, enabled: [] }
  if (!isRecord(config) || config.version !== 1 || !Array.isArray(config.enabled) || !config.enabled.every(v => typeof v === "string")
    || (config.exportRoots !== undefined && (!Array.isArray(config.exportRoots) || !config.exportRoots.every(v => typeof v === "string")))) {
    return yield* fail("invalid", "Cannot add Jam to .overmaind/extensions.json: expected a version 1 extension registry")
  }
  const enabled = config.enabled
  const roots: string[] = config.exportRoots ?? []
  const exports = exportRoot(project)
  const manifest = project.toolkit + "/overmaind-extension.json"
  if (enabled.includes(manifest) && roots.includes(exports)) return
  yield* files.writeJson(REGISTRY, { ...config, enabled: [...new Set([...enabled, manifest])], exportRoots: [...new Set([...roots, exports])] }, safe)
}))

const media: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".glb": "model/gltf-binary",
  ".wav": "audio/wav", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".mp4": "video/mp4", ".webm": "video/webm"
}
const readable = (name: string) => name.replace(/[-_]/g, " ")
const label = (name: string) => readable(name).replace(/^./, c => c.toUpperCase())

function describeArtifacts(record: StepRecord, outputRoles: ReadonlySet<string>) {
  const files = record.files.filter(file => outputRoles.has(file.role) && media[extname(file.path).toLowerCase()] !== undefined)
  const hasModel = files.some(file => extname(file.path).toLowerCase() === ".glb")
  const used = new Map<string, number>()
  const outputs = files.map(file => {
    const base = [file.role, file.key].filter(Boolean).join(".")
    const n = (used.get(base) ?? 0) + 1
    used.set(base, n)
    return {
      slot: n > 1 ? base + "." + n : base, role: "primary",
      label: label(file.key ?? file.role), mediaType: media[extname(file.path).toLowerCase()]!,
      source: file.path, sha256: file.sha256
    }
  })
  // Only an explicitly labeled preview is published from the evidence list. Origin notes,
  // reports, traces and unlabelled evidence remain in the producer's ledger.
  const preview = record.evidence.find(file => file.label === "preview" && media[extname(file.path).toLowerCase()]?.startsWith("image/"))
  if (hasModel && preview && outputs.filter(file => file.mediaType === "model/gltf-binary").length === 1) {
    outputs.push({ slot: outputs.find(file => file.mediaType === "model/gltf-binary")!.slot, role: "preview",
      label: "Model preview", mediaType: media[extname(preview.path).toLowerCase()]!, source: preview.path, sha256: preview.sha256 })
  }
  return outputs
}

type RecordedArtifact = ReturnType<typeof describeArtifacts>[number]
type Artifact = Omit<RecordedArtifact, "source"> & { bytes: Uint8Array }
const imageLimit = 20 * 1024 ** 2
const audioLimit = 25 * 1024 ** 2
const videoLimit = 50 * 1024 ** 2

function verifyArtifact(files: ProjectFiles["Service"], source: string, hash: string, limit: number, recordId: string) {
  return Effect.gen(function*() {
    const input = yield* files.resolve(source, safe)
    return yield* attemptPromise("verify Jam artifact", async () => {
      const handle = await fs.open(input, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const stat = await handle.stat()
        if (!stat.isFile() || stat.size > limit) throw Error(`File exceeds the publication budget: ${source}`)
        // Read at most the recorded size plus one. Detect growth and substitution before exporting.
        const buffer = Buffer.alloc(stat.size + 1)
        let offset = 0
        while (offset < buffer.length) {
          const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
          if (!bytesRead) break
          offset += bytesRead
        }
        const data = buffer.subarray(0, offset)
        if (offset !== stat.size || createHash("sha256").update(data).digest("hex") !== hash) throw Error(`File changed since record ${recordId}: ${source}`)
        return data
      } finally { await handle.close() }
    }, "conflict")
  })
}

function selectMedia(step: ResolvedStep, record: StepRecord, recipe: string) {
  return Effect.gen(function*() {
    const files = yield* ProjectFiles
    const gallery = visualStage(step)
    const outputs = describeArtifacts(record, new Set(step.produces.map(output => output.role)))
    const models = outputs.filter(file => file.mediaType === "model/gltf-binary")
    const artifacts: Artifact[] = []
    const hashes = new Set<string>()
    let remaining = 64 * 1024 ** 2
    let omitted = 0
    const add = (artifact: Artifact) => {
      artifacts.push(artifact)
      hashes.add(artifact.sha256)
      remaining -= artifact.bytes.length
    }
    const addFile = (file: RecordedArtifact) => Effect.gen(function*() {
      const { source, ...descriptor } = file
      const limit = file.mediaType === "model/gltf-binary" ? 50 * 1024 ** 2 : file.mediaType.startsWith("audio/") ? audioLimit
        : file.mediaType.startsWith("video/") ? videoLimit : imageLimit
      const bytes = yield* verifyArtifact(files, source, file.sha256, Math.min(remaining, limit), record.id)
      add({ ...descriptor, bytes })
    })
    // An enriched stage shows what changed in that stage. Mesh and delivery own the interactive model.
    if (gallery === "texture") {
      const byModel = new Set<string>()
      for (const [i, model] of models.entries()) {
        if (byModel.has(model.sha256)) continue
        byModel.add(model.sha256)
        const verified = yield* verifyArtifact(files, model.source, model.sha256, 50 * 1024 ** 2, record.id)
        const maps = yield* attemptPromise("extract embedded texture maps", () => embeddedTextureMaps(verified), "malformed")
        for (const map of maps) {
          const sha256 = createHash("sha256").update(map.bytes).digest("hex")
          if (hashes.has(sha256)) continue
          if (artifacts.length >= 16 || map.bytes.length > Math.min(remaining, imageLimit)) { omitted++; continue }
          add({ ...map, slot: models.length > 1 ? i + "." + map.slot : map.slot,
            label: models.length > 1 ? model.label + " · " + map.label : map.label,
            role: artifacts.length ? "reference" : "primary", sha256 })
        }
      }
    }
    for (const [slot, label, ...aliases] of stageViews.get(gallery) ?? []) {
      const views = record.evidence.filter(file => file.label && (file.label === slot || aliases.includes(file.label)) &&
        media[extname(file.path).toLowerCase()]?.startsWith("image/"))
      for (const [index, file] of views.entries()) {
        if (hashes.has(file.sha256)) continue
        if (artifacts.length >= 16) { omitted++; continue }
        yield* addFile({ slot: index ? slot + "." + (index + 1) : slot, role: artifacts.length ? "reference" : "primary",
          label: views.length === 1 ? label : label + " " + (index + 1),
          mediaType: media[extname(file.path).toLowerCase()]!, sha256: file.sha256, source: file.path })
      }
    }
    const enriched = artifacts.length > 0
    // Also retain explicitly declared standalone images. Use the original immutable publication
    // verbatim when there are no stage-specific visuals (including its original preview and slots).
    for (const output of outputs) {
      if (enriched && (output.role === "preview" || output.mediaType === "model/gltf-binary" || hashes.has(output.sha256))) continue
      if (enriched && artifacts.length >= 16) { omitted++; continue }
      yield* addFile(enriched ? { ...output, slot: "file." + artifacts.length, role: "reference" } : output)
    }
    // Sound plays in the viewer, one player per take: a voice recipe's lines are voice, any other audio is sound.
    const audio = outputs.length > 0 && outputs.every(file => file.mediaType.startsWith("audio/"))
    // Clips play in the viewer on a loop, each judged on its own.
    const video = outputs.length > 0 && outputs.every(file => file.mediaType.startsWith("video/"))
    const type = enriched ? gallery : models.length ? "model" : audio ? (recipe.startsWith("voice") ? "voice" : "sound") : video ? "motion"
      : step.id === "concept" || step.id === "turnaround" ? step.id : "image"
    return { type, enriched, artifacts, omitted }
  })
}

export const stageRecord = (context: RunContext, stepId: string, recordId: string, options: { dryRun?: boolean } = {}) => Effect.gen(function*() {
  const record = context.ref.run.steps[stepId]?.records.find(r => r.id === recordId)
  if (!record) return yield* fail("not_found", `No record ${recordId} on ${runKey(context.ref.run)} step ${stepId}`)
  const step = context.recipe.steps.find(item => item.id === stepId)
  if (!step) return yield* fail("conflict", `The recipe no longer defines step ${stepId}`)
  const selected = yield* selectMedia(step, record, context.recipe.id)
  const key = [runKey(context.ref.run), stepId, record.id].join("/") + (selected.enriched ? "/visuals-v1" : "")
  const result = { record: key, artifacts: selected.artifacts.length, ...(selected.omitted ? { omitted: selected.omitted } : {}) }
  if (!selected.artifacts.length) return { ...result, receipt: null }
  const files = yield* ProjectFiles
  const toolkit = yield* Toolkit
  const subprocess = yield* Process
  const config = (yield* files.exists(REGISTRY)) ? yield* files.readJson(REGISTRY, safe) : null
  if (!isRecord(config) || !Array.isArray(config.enabled) || !config.enabled.includes(context.config.toolkit + "/overmaind-extension.json")) {
    return yield* fail("invalid", "This project has not enabled the Jam workflow extension", { fix: `run "jam recipe workflow ${context.recipe.id}"` })
  }
  const folder = yield* files.resolve(exportRoot(context.config), safe)
  const dir = yield* attemptPromise("create private Jam export", async () => {
    await fs.mkdir(folder, { recursive: true, mode: 0o700 })
    return fs.mkdtemp(join(folder, "record-"))
  })
  const relative = yield* files.relative(dir)
  return yield* Effect.gen(function*() {
    const artifacts = []
    for (const [i, artifact] of selected.artifacts.entries()) {
      const { bytes, ...descriptor } = artifact
      const file = relative + "/" + i
      yield* files.writeBytes(file, bytes, safe)
      artifacts.push({ ...descriptor, file })
    }
    const title = label(context.ref.run.id) + " · " + label(stepId)
    yield* files.writeJson(relative + "/manifest.json", { type: "jam/" + selected.type, record: key, title, artifacts }, safe)
    const reply = yield* subprocess.text(process.execPath, [toolkit.path("node_modules/overmaind/bin/overmaind"), "--project", files.root,
      "artifacts", "stage", "--manifest", "@" + relative + "/manifest.json", ...(options.dryRun ? ["--dry-run"] : []), "--json"], { cwd: files.root, maxBytes: 64 * 1024, timeoutMs: 120000 })
    const parsed: unknown = yield* attempt("decode staging receipt", () => JSON.parse(reply))
    if (options.dryRun && isRecord(parsed) && parsed.valid === true) {
      return { ...result, receipt: typeof parsed.predictedReceipt === "string" ? parsed.predictedReceipt : null }
    }
    if (!isRecord(parsed) || typeof parsed.receipt !== "string" || !parsed.receipt) return yield* fail("malformed", "overmAInd returned no staging receipt")
    return { ...result, receipt: parsed.receipt }
  }).pipe(Effect.ensuring(Effect.promise(() => fs.rm(dir, { recursive: true, force: true }))))
})
