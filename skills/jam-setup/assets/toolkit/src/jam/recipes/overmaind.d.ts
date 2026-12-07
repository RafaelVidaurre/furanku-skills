declare module "overmaind/dist/markdown.js" {
  export interface WorkflowDefinition {
    file: string
    title: string
    description: string
    revision: string
    starts?: Record<string, {at: string}>
    steps: {outcomes: string[]; id: string; title: string; instructions: string; call?: string; bindings?: Record<string, unknown>}[]
  }
  export class Library {
    constructor(root: string)
    graph(file: string): Record<string, WorkflowDefinition>
  }
}
