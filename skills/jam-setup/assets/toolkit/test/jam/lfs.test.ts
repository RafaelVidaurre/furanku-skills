// Git LFS is the person's decision: jam-setup's lfs.mjs proposes rules and changes nothing until
// asked, writes them in one marked block with --apply, and takes that block out with --remove.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"
import { tempProject } from "../support.ts"
import { CONFIG, TOOLKIT } from "./fixtures.ts"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const LFS = join(TOOLKIT, "../../scripts/lfs.mjs")
const lfs = (root: string, ...args: ReadonlyArray<string>) => {
  const result = spawnSync(process.execPath, [LFS, "--project", root, ...args], { encoding: "utf8", env: { ...process.env, HOME: root } })
  return { status: result.status, stderr: result.stderr, json: (result.status === 0 ? JSON.parse(result.stdout) : null) as Record<string, Any> }
}

describe("lfs.mjs", () => {
  it("proposes rules for the content folders and writes nothing; --apply writes one block beside the project's own rules; --remove takes only that block out", () => {
    const own = "*.psd filter=lfs diff=lfs merge=lfs -text\n"
    const root = tempProject({ git: true, files: { ".gitattributes": own, "jam.config.json": JSON.stringify({ ...CONFIG, roots: { scratch: "content/.work", delivered: "content/final", scan: ["content", "audio"] } }) } })
    const proposal = lfs(root)
    assert.equal(proposal.status, 0, proposal.stderr)
    assert.deepEqual(proposal.json["folders"], ["content", "audio"])
    assert.deepEqual(proposal.json["existingRules"], ["*.psd filter=lfs diff=lfs merge=lfs -text"])
    assert.ok((proposal.json["proposed"] as Array<string>).includes("content/**/*.png filter=lfs diff=lfs merge=lfs -text"))
    assert.match(proposal.json["written"], /^nothing/)
    assert.equal(readFileSync(join(root, ".gitattributes"), "utf8"), own)

    const applied = lfs(root, "--apply")
    assert.equal(applied.json["written"], "added to .gitattributes")
    const text = readFileSync(join(root, ".gitattributes"), "utf8")
    assert.ok(text.startsWith(own) && text.includes("# >>> jam toolkit: content binaries in Git LFS\ncontent/**/*.glb filter=lfs"))
    assert.equal(lfs(root, "--apply").json["written"], "already in .gitattributes")
    assert.equal(lfs(root, "--remove").json["written"], "removed from .gitattributes")
    assert.equal(readFileSync(join(root, ".gitattributes"), "utf8"), own)
  })

  it("--folder names the folders in a project without jam.config.json; with nothing to propose, --apply refuses", () => {
    const root = tempProject({ git: true })
    assert.match(lfs(root).json["note"], /nothing to propose/)
    assert.match(lfs(root, "--apply").stderr, /nothing to apply/)
    assert.ok(!existsSync(join(root, ".gitattributes")))
    assert.deepEqual(lfs(root, "--folder", "Assets/Art/").json["folders"], ["Assets/Art"])
  })
})
