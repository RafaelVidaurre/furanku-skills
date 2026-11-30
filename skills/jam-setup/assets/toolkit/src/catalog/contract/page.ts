// How the page is laid out.

export const LIBRARIES = ["content", "assets"] as const
export type Library = typeof LIBRARIES[number]

/** A group of units within a library (which a type selects with `scope`). */
export interface ScopeInput {
  /** A segment of the page's addresses: lower-case letters, digits and hyphens. */
  readonly id: string
  readonly label: string
  readonly description: string
  /** Defaults to Content; the existing `material` scope defaults to Assets. */
  readonly library?: Library
}

export type Scope = ScopeInput & { readonly library: Library }
