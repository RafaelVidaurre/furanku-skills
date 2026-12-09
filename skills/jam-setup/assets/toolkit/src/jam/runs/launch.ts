// Run this toolkit's own command line (and through it overmaind) as a child process.
import { execFile } from "node:child_process"
import { fileURLToPath } from "node:url"

const launcher = fileURLToPath(new URL("../../../jam.mjs", import.meta.url))
export class WorkflowError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** Fixed local executable and argv only. execFile errors include the actual claim, so never rethrow them. */
export function jam<A>(root: string, args: string[], stateDir?: string): Promise<A> {
  return new Promise((ok, no) => {
    execFile(
      process.execPath,
      [launcher, "--root", root, ...args, "--json"],
      {
        cwd: root,
        env: { ...process.env, ...(stateDir ? { OVERMAIND_STATE_DIR: stateDir } : {}) },
        timeout: 120_000,
        maxBuffer: 4 * 1024 * 1024
      },
      (error, stdout, stderr) => {
        if (!error) {
          try {
            ok(JSON.parse(stdout))
          } catch {
            no(new WorkflowError("BAD_RESPONSE", "The CLI returned an unreadable response"))
          }
        } else {
          for (const stream of [stdout, stderr]) {
            try {
              const answer = JSON.parse(stream)
              if (typeof answer.error === "string") {
                no(new WorkflowError(answer.error, String(answer.message || answer.error)))
                return
              }
            } catch {
              /* the other stream may hold the structured error */
            }
          }
          no(new WorkflowError("UNAVAILABLE", "The project CLI could not complete the request"))
        }
      }
    )
  })
}
