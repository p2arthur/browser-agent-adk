# Browser Agent ADK

A TypeScript kit for local browser agents that can query app state, act through typed tools, and cite documents. The included PDF reader, Margin, imports a PDF, answers with a quotation and page citation, and lets the local model call the reader’s own page-navigation function.

## Install

```sh
npm install @p2arthur/browser-agent-adk
```

## Run the reader from the source checkout

From this directory, use Node 22.12 or newer and a WebGPU-capable browser.

```sh
npm ci
npm run reader
```

Open [Margin on localhost](http://127.0.0.1:5191/). The first question that needs inference loads the pinned Qwen 2.5 Coder 1.5B model through WebInference SDK (about 1.12 GB). Initial model and runtime downloads need a connection. PDF parsing, retrieval, inference and page navigation run on your device. The example registers one local tool and sends no documents or questions to a model service.

A two-page fictional archive manifest is bundled. Ask **Where should amber-tagged cases be returned?** Then ask **Take me to the page that supports that.** The quote links to page 2. The action turns the reader to that page. **Open PDF** accepts your own text-based PDF up to 10 MB and 120,000 extracted characters. Scanned documents require OCR first.

## Run the task board

Run `npm run board` and open [the task board](http://127.0.0.1:5192/). Ask **What’s overdue?** and then **Open the first task**. Mark the oldest task complete and repeat the two questions. Qwen routes the requests locally. The list comes directly from the current board.

```ts
const agent = createAgent({ model, tools: [listTasks, openTask] })
const listing = await agent.run('What’s overdue?')
const opened = await agent.run('Open the first task')
```

Declare a lookup with `kind: 'read'`. Its handler can return JSON in `data` alongside the user-facing `message`. Tools default to actions. A follow-up handler receives the immediately preceding turn’s `previousTool`, including its name, status and data. The [board implementation](examples/task-board/main.ts) resolves an ordinal to a stable task ID and checks it against current state before opening the detail view.

The next routing prompt includes the preceding tool’s observed status, arguments, message and bounded result data. A status reply exposes the original handler outcome and call arguments in `turn.receipt`, so the UI can still render a pending link even if the message contains only a short status. On an explicit retry, the runner revalidates the previous arguments and checks tool availability again. Status replies keep the receipt available within the same session and document.

Omitting `memory` gives the agent its own tab memory. Omitting `documentId` skips document search. Calls can share an explicit `session` or use the default. Custom memory providers receive an empty document ID for tool-only history.

## Use the model already open in your app

```ts
import { createAgent, createTabMemory, fromChatSession } from '@p2arthur/browser-agent-adk'

const memory = createTabMemory()
await memory.index({ id: 'field-notes', title: 'Field notes.txt', pages: paragraphs })
const agent = createAgent({ model: fromChatSession(openGemmaSession), memory })
const turn = await agent.run('What should I pack?', { documentId: 'field-notes' })
// turn.text is the verified quote; turn.sources[0]?.page is the paragraph number.
```

Keep the memory instance for the lifetime of the attachment. Each instance is isolated, including from other agents in the same tab. Reloading the page or calling `memory.close()` discards its index and history. Both memory providers accept the same optional encoder and use the same ranking.

The adapter resets the borrowed session before **every generation**, including tool routing and quote extraction. This clears the SDK conversation context. The app retains ownership, serializes its own direct session calls with agent runs, and disposes the session when finished.

## Build an agent

The package exports an inference adapter, IndexedDB document memory, typed tools, and an agent runner. The reader imports the same public entry point as an installed app. The npm tarball includes its example source and sample PDF under `examples/reader/`.

```ts
import { createAgent, createBrowserMemory, defineTool, webInference } from '@p2arthur/browser-agent-adk'
import { z } from 'zod'

const memory = createBrowserMemory('my-reader')
// Supply one string per physical page and use a stable ID for this file version.
await memory.index({ id: fileHash, title: file.name, pages: extractedPages })

const goToPage = defineTool({
  name: 'goToPage',
  description: 'Display the page cited by the previous answer.',
  parameters: z.strictObject({ source: z.number().int().positive() }),
  examples: [{ request: 'Show me the source page.', args: { source: 1 } }],
  available: ({ sources }) => sources.length > 0,
  async execute({ source }, { sources }) {
    const passage = sources[source - 1]
    if (!passage || passage.documentId !== fileHash) {
      return { status: 'blocked', message: 'Citation unavailable in this document.' }
    }
    await reader.displayPage(passage.page)
    return { status: 'success', message: `Showing page ${passage.page}.` }
  },
})

const model = webInference()
const agent = createAgent({ model, memory, tools: [goToPage] })
const answer = await agent.run('Where should amber-tagged cases be returned?', { documentId: fileHash })
const navigation = await agent.run('Take me to the page that supports that.', { documentId: fileHash })
```

Here `reader.displayPage`, `extractedPages`, and `fileHash` come from the host application. The complete implementation is in [the reader](examples/reader/main.ts).

- **Evidence.** The default index uses weighted keyword matches over overlapping, page-bounded passages. Supply an encoder as the second argument to `createBrowserMemory` to blend lexical scores with dot products of normalized local embeddings. Give each encoder version a distinct ID. The bundled reader uses keyword retrieval.
- **Answers.** For this first release, the agent accepts a verbatim span from retrieved text and returns the passage alongside it. Unmatched output produces an abstention. Exact matching establishes provenance. It cannot guarantee that a selected quote answers the question.
- **Sessions.** Completed turns and citations are stored under the session and document IDs. The optional `session` run option defaults to `default`. The latest turn supplies the citation context for a tool follow-up. The reader also keeps the most recently opened PDF in IndexedDB for reloads. Its database is separate from the earlier browser agent demo.
- **Tools.** Only registered functions are callable. The runtime validates model-generated arguments before execution and returns the handler’s outcome. It makes at most one tool call per turn. Tool selection uses the current user request, registered definitions, and citation count. The answer-generation path cannot execute tools. Network access depends on the tools an app registers.
- **Models.** `webInference(repo, onProgress)` accepts a chat repository from the installed SDK catalog. The bundled reader uses Qwen. Apps may also supply their own local `ChatModel`. Pass an AbortSignal in the run options to cancel. Call `model.dispose()` when retiring the agent.

## Verify

```sh
npm test
npm run reader:build
npm run board:build
```

The package builds to `dist/` with TypeScript declarations. The reader build outputs a static app in `examples/reader/dist/`.
