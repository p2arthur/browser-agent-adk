export interface Passage {
  documentId: string
  title: string
  page: number
  text: string
}

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

export interface ToolOutcome {
  data?: JsonValue
  status: 'success' | 'blocked' | 'error'
  message: string
}

export interface Turn {
  question: string
  text: string
  sources: Passage[]
  /** Arguments proposed for this invocation. Each retry is validated again. */
  toolInput?: JsonValue
  /** A previously observed outcome being displayed, with no new invocation. */
  receipt?: ToolOutcome & { name: string; input?: JsonValue }
  toolStatusReply?: boolean
  tool?: ToolOutcome & { name: string }
}

export interface ChatModel {
  generate(prompt: string, signal?: AbortSignal): Promise<string>
}

export interface AgentMemory {
  search(documentId: string, question: string, signal?: AbortSignal): Promise<Passage[]>
  history(session: string, documentId: string): Promise<Turn[]>
  append(session: string, documentId: string, turn: Turn): Promise<void>
}
