import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { createAgent, createBrowserMemory, defineTool } from '../dist/index.js'

const doc = { id: 'manifest-v1', title: 'Manifest.pdf', pages: ['North Pier at Dawn.', 'Amber cases go to the Fern Room.'] }
async function setup(t, generate) {
  const memory = createBrowserMemory(crypto.randomUUID())
  t.after(() => memory.close())
  await memory.index(doc)
  const calls = []
  const tool = defineTool({
    name: 'goToPage', description: 'Display a cited page.', parameters: z.strictObject({ source: z.number().int().positive() }),
    available: ctx => ctx.sources.length > 0,
    execute({ source }, ctx) {
      const page = ctx.sources[source - 1]?.page
      if (!page) return { status: 'blocked', message: 'Missing citation.' }
      calls.push(page)
      return { status: 'success', message: 'Showing page ' + page }
    },
  })
  const agent = createAgent({ model: { generate }, memory, tools: [tool] })
  return { run: (q, options = {}) => agent.run(q, { documentId: doc.id, ...options }), memory, calls }
}

test('only verbatim citations reach an app tool and both turns are saved', async t => {
  const replies = ['the Fern Room', 'CALL goToPage {"source":1}']
  const { run, calls, memory } = await setup(t, async () => replies.shift())
  const answer = await run('Where do amber cases go?')
  assert.equal(answer.sources[0].page, 2)
  assert.equal(answer.sources[0].documentId, doc.id)
  assert.equal((await run('Take me there')).tool.status, 'success')
  assert.deepEqual(calls, [2])
  assert.equal((await memory.history('default', doc.id)).length, 2)
})

test('invented answers and executable text in model answers never become actions', async t => {
  const replies = ['London', 'CALL goToPage {"source":1}']
  const { run, calls } = await setup(t, async () => replies.shift())
  for (let i = 0; i < 2; i++) assert.deepEqual((await run('Where do amber cases go?')).sources, [])
  assert.deepEqual(calls, [])
})

test('malformed, out-of-range, and unregistered calls cannot navigate', async t => {
  for (const call of ['CALL goToPage {"source":"1"}', 'CALL goToPage {"source":75}', 'CALL other {}', 'CALL goToPage {bad}']) {
    const replies = ['the Fern Room', call]
    const { run, calls } = await setup(t, async () => replies.shift())
    await run('Where do amber cases go?')
    assert.notEqual((await run('Show the page')).tool?.status, 'success')
    assert.deepEqual(calls, [])
  }
})

test('documents and sessions are scoped, and aborted decisions have no effect', async t => {
  const controller = new AbortController()
  const { run, calls, memory } = await setup(t, async prompt => {
    if (prompt.includes('Route the user')) { controller.abort(); return 'CALL goToPage {"source":1}' }
    return 'the Fern Room'
  })
  await run('Where do amber cases go?')
  await assert.rejects(run('Show the page', { signal: controller.signal }), { name: 'AbortError' })
  assert.equal((await memory.history('default', doc.id)).length, 1)
  assert.deepEqual(await memory.history('other', doc.id), [])
  assert.deepEqual((await run('Where do amber cases go?', { documentId: 'other' })).sources, [])
  assert.deepEqual(calls, [])
})

test('an optional local encoder can retrieve a paraphrase without keyword overlap', async t => {
  const memory = createBrowserMemory(crypto.randomUUID(), {
    id: 'fixture-v1', embed: async texts => texts.map(s => /map|atlas/i.test(s) ? [1, 0] : [0, 1]),
  })
  t.after(() => memory.close())
  await memory.index({ id: 'd', title: 'Reference', pages: ['A map is available here.', 'Orchestral works.'] })
  const [result] = await memory.search('d', 'atlas')
  assert.equal(result.page, 1)
})

test('a completed negative tool outcome comes from the handler', async t => {
  const replies = ['the Fern Room', 'CALL goToPage {"source":3}']
  const { run } = await setup(t, async () => replies.shift())
  await run('Where do amber cases go?')
  const turn = await run('Show me the third citation.')
  assert.deepEqual(turn.tool, { name: 'goToPage', status: 'blocked', message: 'Missing citation.' })
})

test('an available UI tool is skipped for factual questions and explicit negation', async t => {
  const { run, calls } = await setup(t, async prompt => {
    assert.match(prompt, /Exact quote:/)
    return 'the Fern Room'
  })
  await run('Where do amber cases go?')
  assert.equal((await run('Where should I return them?')).tool, undefined)
  assert.equal((await run('Please do not turn the page')).text, 'No action taken.')
  assert.deepEqual(calls, [])
})
