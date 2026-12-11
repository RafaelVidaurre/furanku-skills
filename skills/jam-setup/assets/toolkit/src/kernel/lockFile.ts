// Exclusive lock files, shared by every writer that guards a file with one. Taking a lock is
// atomic and complete: the holder is written to a file of its own and linked into place, so a
// lock file always names its holder. A command can be killed while it holds a lock (a caller's
// time limit sends SIGKILL, which runs no cleanup); a lock whose holder ran on this machine and
// has exited is taken over by the next writer, so it never blocks the next attempt.
import { randomUUID } from "node:crypto"
import * as fsp from "node:fs/promises"
import { hostname } from "node:os"

export const processAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (cause) {
    return (cause as { code?: string }).code === "EPERM"
  }
}

const codeOf = (cause: unknown): string | undefined => (cause as { code?: string }).code
const beside = (full: string, what: string): string => `${full}.${process.pid}.${randomUUID().slice(0, 8)}.${what}`

/** The holder named by a lock file's text has exited on this machine. Unknown holders are not. */
const exitedHere = (text: string): boolean => {
  try {
    const holder = JSON.parse(text) as { pid?: unknown; host?: unknown }
    return holder.host === hostname() && Number.isSafeInteger(holder.pid) && (holder.pid as number) > 0 && !processAlive(holder.pid as number)
  } catch {
    return false
  }
}

/**
 * Remove the lock file when its holder exited on this machine; true when the lock is free. The
 * file is moved aside before it is removed and checked again there, so a lock another writer
 * took in the meantime is put back rather than removed.
 */
const clearExited = async (full: string): Promise<boolean> => {
  let text: string
  try {
    text = await fsp.readFile(full, "utf8")
  } catch (cause) {
    if (codeOf(cause) === "ENOENT") return true
    throw cause
  }
  if (!exitedHere(text)) return false
  const aside = beside(full, "exited")
  try {
    await fsp.rename(full, aside)
  } catch (cause) {
    if (codeOf(cause) === "ENOENT") return true
    throw cause
  }
  try {
    if ((await fsp.readFile(aside, "utf8")) === text) return true
    await fsp.link(aside, full).catch(() => undefined)
    return false
  } finally {
    await fsp.rm(aside, { force: true })
  }
}

/**
 * Take the lock at `full` (its folder exists) for `holder`, which names this process's pid and
 * host. False when another writer that is alive, or that cannot be verified, holds it.
 */
export const takeLock = async (full: string, holder: { readonly pid: number; readonly host: string }): Promise<boolean> => {
  const staged = beside(full, "new")
  await fsp.writeFile(staged, JSON.stringify(holder), { flag: "wx" })
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await fsp.link(staged, full)
        return true
      } catch (cause) {
        if (codeOf(cause) !== "EEXIST") throw cause
      }
      if (!(await clearExited(full))) return false
    }
    return false
  } finally {
    await fsp.rm(staged, { force: true })
  }
}
