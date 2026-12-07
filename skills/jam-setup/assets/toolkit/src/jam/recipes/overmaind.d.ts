declare module "overmaind/dist/markdown.js" {
  export interface WorkflowDefinition {
    file: string
    title: string
    description: string
    revision: string
    internal?: true
    starts?: Record<string, {at: string}>
    steps: {outcomes: string[]; id: string; title: string; instructions: string; call?: string; fork?: Record<string, {call: string}>; bindings?: Record<string, unknown>}[]
  }
  export class Library {
    constructor(root: string)
    files(): string[]
    load(file: string): WorkflowDefinition
    graph(file: string): Record<string, WorkflowDefinition>
    sharedStep(file: string, step: string): string | undefined
  }
}
