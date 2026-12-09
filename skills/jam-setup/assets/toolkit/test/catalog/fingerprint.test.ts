// A source's inputs are fingerprinted to tell whether they changed; a folder input covers every
// file under it, however many there are.
import * as Effect from "effect/Effect"
import assert from "node:assert/strict"
import { test } from "node:test"
import { fingerprint } from "../../src/catalog/fingerprint.ts"
import type { ProjectFiles, WalkedFile } from "../../src/kernel/ProjectFiles.ts"

/** A project whose only folder, `art`, holds these files. */
const folderOf = (inside: ReadonlyArray<WalkedFile>) => ({
  stat: (path: string) => Effect.succeed(path === "art" ? { kind: "directory" } : null),
  walkStats: () => Effect.succeed(inside)
}) as unknown as ProjectFiles["Service"]

test("a folder of more files than a call takes arguments is fingerprinted, and a change to one file changes it", async () => {
  const many = Array.from({ length: 200_000 }, (_, i) => ({ path: `art/${i}.png`, size: 1, mtimeMs: 1 }))
  const before = await Effect.runPromise(fingerprint(folderOf(many), ["art"]))
  const touched = many.map((file, i) => (i === 123_456 ? { ...file, mtimeMs: 2 } : file))
  assert.notEqual(await Effect.runPromise(fingerprint(folderOf(touched), ["art"])), before)
})
