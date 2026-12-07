// Whether the engine adapter in force provides a command (for a kind) or states a fact.
// A workflow check routes on the answer, so reading it never changes anything.
import { raise } from "../../kernel/errors.ts"
import { isRecord } from "../../kernel/hash.ts"
import type { ResolvedAdapter } from "./Engine.ts"
import { factAt } from "./factPath.ts"
import { takesKind } from "./schema.ts"

export type SupportsQuery =
  | { readonly command: string; readonly kind: string | null }
  | { readonly fact: string }

export interface SupportsAnswer {
  readonly supported: boolean
  readonly adapter: string
  readonly query: SupportsQuery
  /** Why it is unavailable. */
  readonly reason?: string
}

const name = (value: unknown): value is string => typeof value === "string" && value.trim() !== ""

/** The query a check passes as JSON: {command, kind} with kind a string or null, or {fact}. */
export const parseQuery = (input: unknown): SupportsQuery => {
  const usage = { fix: `pass {"command": "<command>", "kind": "<kind>" or null} or {"fact": "<dotted fact>"}` }
  if (!isRecord(input)) return raise("invalid", "the query must be a JSON object", usage)
  const keys = Object.keys(input).sort().join(",")
  if (keys === "fact") {
    if (!name(input.fact)) return raise("invalid", "fact must name a fact", usage)
    return { fact: input.fact }
  }
  if (keys === "command" || keys === "command,kind") {
    if (!name(input.command)) return raise("invalid", "command must name an adapter command", usage)
    const kind = input.kind ?? null
    if (kind !== null && !name(kind)) return raise("invalid", "kind must name a kind, or be null", usage)
    return { command: input.command, kind }
  }
  return raise("invalid", `unexpected fields: ${keys || "none"}`, usage)
}

const unavailable = (current: ResolvedAdapter, query: SupportsQuery, reason: string): SupportsAnswer =>
  ({ supported: false, adapter: current.id, query, reason })

export const supports = (current: ResolvedAdapter, query: SupportsQuery): SupportsAnswer => {
  if ("fact" in query) {
    const value = factAt(current.facts, [query.fact])
    return value === undefined || value === null
      ? unavailable(current, query, `engine adapter ${current.id} states no ${query.fact} fact`)
      : { supported: true, adapter: current.id, query }
  }
  if (!current.provides.includes(query.command)) {
    return unavailable(current, query, current.source === "default"
      ? `no engine adapter is configured, so there is no ${query.command} command`
      : `engine adapter ${current.id} has no ${query.command} command`)
  }
  const listed = current.adapter.commands?.[query.command]?.kinds
  if (query.kind !== null && !takesKind(listed, query.kind)) {
    return unavailable(current, query, `engine adapter ${current.id}'s ${query.command} command ${listed === undefined ? `lists no kinds, and takes ${query.kind} only when it lists it` : `takes ${listed.join(", ")}, not ${query.kind}`}`)
  }
  return { supported: true, adapter: current.id, query }
}
