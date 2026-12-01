import { openDB, type DBSchema } from 'idb'
import type { AgentMemory, Passage, Turn } from './types.js'

export interface PageDocument { id: string; title: string; pages: string[] }
type Embed = (texts: string[], signal?: AbortSignal) => Promise<number[][]>
interface Chunk { page: number; text: string; vector?: number[] }
interface Database extends DBSchema {
  documents: { key: string; value: { id: string; title: string; chunks: Chunk[]; encoder?: string } }
  turns: { key: number; value: { session: string; documentId: string; turn: Turn }; indexes: { conversation: [string, string] } }
}

const stop = new Set('a an and are as at be by did do does for from how i in is it long of on or should that the them there this to was what when where which who with'.split(' '))
function words(text: string) {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]+(?:[-’'][\p{L}\p{N}]+)*/gu) ?? []).filter(w => !stop.has(w)))
}

// Overlap neighboring passages, but never cross a physical page boundary.
function chunksOf(pages: string[]): Chunk[] {
  return pages.flatMap((page, i) => {
    const tokens = page.trim().split(/\s+/u).filter(Boolean)
    const chunks: Chunk[] = []
    for (let start = 0; start < tokens.length; start += 52) {
      chunks.push({ page: i + 1, text: tokens.slice(start, start + 64).join(' ') })
      if (start + 64 >= tokens.length) break
    }
    return chunks
  })
}

type Encoder = { id: string; embed: Embed }
type IndexedDocument = Database['documents']['value']
interface Storage extends Pick<AgentMemory, 'append' | 'history'> {
  get(id: string): Promise<IndexedDocument | undefined>
  put(doc: IndexedDocument, signal?: AbortSignal): Promise<void>
  close(): Promise<void>
}

function createMemory(storage: Storage, encoder?: Encoder) {
  async function index({ id, title, pages }: PageDocument, signal?: AbortSignal) {
    const chunks = chunksOf(pages)
    if (!id || !title || !chunks.length) throw new Error('Choose a document with readable text.')
    signal?.throwIfAborted()
    if (encoder) {
      const vectors = await encoder.embed(chunks.map(c => c.text), signal)
      const width = vectors[0]?.length
      if (!width || vectors.length !== chunks.length || vectors.some(v => v.length !== width || !v.every(Number.isFinite))) {
        throw new Error('The encoder returned inconsistent vectors.')
      }
      chunks.forEach((c, i) => { c.vector = vectors[i] })
    }
    signal?.throwIfAborted()
    await storage.put({ id, title, chunks, encoder: encoder?.id }, signal)
  }

  async function search(documentId: string, question: string, signal?: AbortSignal): Promise<Passage[]> {
    const doc = await storage.get(documentId)
    if (!doc) return []
    const terms = [...words(question)]
    const sets = doc.chunks.map(c => words(c.text))
    const weights = terms.map(t => 1 + Math.log((1 + sets.length) / (1 + sets.filter(s => s.has(t)).length)))
    const total = weights.reduce((a, b) => a + b, 0)
    const query = encoder && doc.encoder === encoder.id ? (await encoder.embed([question], signal))[0] : undefined
    signal?.throwIfAborted()
    return doc.chunks.map((c, i) => {
      const lexical = terms.reduce((sum, t, j) => sum + (sets[i].has(t) ? weights[j] : 0), 0) / (total || 1)
      const semantic = query && c.vector?.length === query.length ? c.vector.reduce((s, n, j) => s + n * query[j], 0) : 0
      return { c, score: lexical + (semantic >= 0.35 ? semantic : 0) }
    }).filter(hit => hit.score > 0).sort((a, b) => b.score - a.score).slice(0, 3)
      .map(({ c }) => ({ documentId, title: doc.title, page: c.page, text: c.text }))
  }
  return { index, search, history: storage.history, append: storage.append, close: storage.close }
}

export function createBrowserMemory(name: string, encoder?: Encoder) {
  const database = openDB<Database>(name, 1, {
    upgrade(db) {
      db.createObjectStore('documents', { keyPath: 'id' })
      db.createObjectStore('turns', { autoIncrement: true }).createIndex('conversation', ['session', 'documentId'])
    },
  })

  return createMemory({
    async get(id) { return (await database).get('documents', id) },
    async put(doc, signal) {
      const db = await database
      signal?.throwIfAborted()
      await db.put('documents', doc)
    },
    async history(session: string, documentId: string) {
      const rows = await (await database).getAllFromIndex('turns', 'conversation', [session, documentId])
      return rows.map(row => row.turn)
    },
    async append(session: string, documentId: string, turn: Turn) {
      await (await database).add('turns', { session, documentId, turn })
    },
    async close() { (await database).close() },
  }, encoder)
}

/** Instance-local memory. Never writes to browser storage. Reloading drops it. */
export function createTabMemory(encoder?: Encoder) {
  const documents = new Map<string, IndexedDocument>()
  const turns = new Map<string, Turn[]>()
  let closed = false
  function ensureOpen() { if (closed) throw new Error('Memory is closed.') }

  return createMemory({
    async get(id) { ensureOpen(); return documents.get(id) },
    async put(doc) { ensureOpen(); documents.set(doc.id, structuredClone(doc)) },
    async history(session, documentId) {
      ensureOpen()
      return structuredClone(turns.get(JSON.stringify([session, documentId])) ?? [])
    },
    async append(session, documentId, turn) {
      ensureOpen()
      const key = JSON.stringify([session, documentId])
      const list = turns.get(key) ?? []
      list.push(structuredClone(turn))
      turns.set(key, list)
    },
    async close() { closed = true; documents.clear(); turns.clear() },
  }, encoder)
}
