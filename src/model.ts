import { listModels, ModelError, openModel, type ChatSession, type LoadProgress } from '@p2arthur/webinference-sdk'
import type { ChatModel } from './types.js'

export const defaultModel = 'litert-community/Qwen2.5-Coder-1.5B-Instruct'

type OpenSession = Pick<ChatSession, 'reset' | 'chat'>
const activeSessions = new WeakSet<OpenSession>()

/** Borrow an app-owned session. Every generation clears the session's history.
 * The owner retains disposal and must serialize its own direct calls with the ADK.
 */
export function fromChatSession(session: OpenSession): ChatModel {
  return {
    async generate(prompt, signal) {
      signal?.throwIfAborted()
      if (activeSessions.has(session)) throw new Error('Model is busy.')
      activeSessions.add(session)
      try {
        await session.reset({ signal })
        signal?.throwIfAborted()
        return await session.chat(prompt, { signal })
      } finally { activeSessions.delete(session) }
    },
  }
}

/** No weights are requested until the first generation. One caller at a time. */
export function webInference(repo = defaultModel, onProgress?: (state: LoadProgress) => void): ChatModel & { dispose(): void } {
  let session: ChatSession | undefined
  let busy = false
  let disposed = false
  return {
    async generate(prompt, signal) {
      if (disposed || busy) throw new Error(disposed ? 'Model disposed.' : 'Model is busy.')
      busy = true
      try {
        signal?.throwIfAborted()
        if (!session) {
          const model = (await listModels({ task: 'chat' })).find(m => m.repo === repo)
          if (!model) throw new Error('This chat model is absent from the installed SDK catalog.')
          session = await openModel(model, { signal, onProgress })
          if (disposed) throw new Error('Model disposed.')
        }
        return await fromChatSession(session).generate(prompt, signal)
      } catch (error) {
        if (!(error instanceof ModelError && error.recovery?.worker === 'usable')) {
          session?.dispose()
          session = undefined
        }
        throw error
      } finally { busy = false }
    },
    dispose() { disposed = true; session?.dispose(); session = undefined },
  }
}
