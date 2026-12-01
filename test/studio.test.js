import assert from 'node:assert/strict'
import test from 'node:test'
import 'fake-indexeddb/auto'
import { createAgent, createBrowserMemory, createTabMemory, fromChatSession } from '../dist/index.js'

const note = { id: 'field-notes', title: 'Field notes.txt', pages: [
  'Volunteers meet at the north dock.',
  'Pack a red flashlight for the night survey.',
] }

test('a borrowed studio session resets for each generation and remains owned by the app', async () => {
  const calls = []
  const signal = new AbortController().signal
  const session = {
    reset(options) { assert.equal(options.signal, signal); calls.push('reset') },
    chat(prompt, options) {
      assert.equal(options.signal, signal)
      assert.match(prompt, /Pack a red flashlight/)
      calls.push('chat')
      return 'a red flashlight'
    },
    dispose() { assert.fail('Only the studio may dispose its session') },
  }
  const memory = createTabMemory()
  await memory.index(note)
  const agent = createAgent({ model: fromChatSession(session), memory })
  for (let i = 0; i < 2; i++) {
    const answer = await agent.run('What should I pack?', { documentId: note.id, signal })
    assert.equal(answer.text, 'a red flashlight')
    assert.equal(answer.sources[0].page, 2)
  }
  assert.deepEqual(calls, ['reset', 'chat', 'reset', 'chat'])
})

test('borrowed adapters share the session lock and recover after cancellation during reset', async () => {
  let resumed
  const controller = new AbortController()
  const session = { reset: () => new Promise(resolve => { resumed = resolve }), chat: () => assert.fail('canceled') }
  const pending = fromChatSession(session).generate('one', controller.signal)
  await assert.rejects(fromChatSession(session).generate('two'), /busy/)
  controller.abort()
  resumed()
  await assert.rejects(pending, { name: 'AbortError' })
  session.reset = async () => {}
  session.chat = async () => 'ready'
  assert.equal(await fromChatSession(session).generate('three'), 'ready')
})

test('both stores rank passages identically and isolate sessions, instances and returned values', async () => {
  const disk = createBrowserMemory(crypto.randomUUID())
  const tab = createTabMemory()
  const turn = { question: 'Pack?', text: 'flashlight', sources: [] }
  for (const memory of [disk, tab]) {
    await memory.index(note)
    await memory.append('a', note.id, turn)
    const history = await memory.history('a', note.id)
    history[0].text = 'mutated'
    assert.equal((await memory.history('a', note.id))[0].text, 'flashlight')
    assert.deepEqual(await memory.history('b', note.id), [])
  }
  assert.deepEqual(await disk.search(note.id, 'flashlight'), await tab.search(note.id, 'flashlight'))
  assert.deepEqual(await createTabMemory().search(note.id, 'flashlight'), [])
  await disk.close()
  await tab.close()
  await assert.rejects(tab.history('a', note.id), /closed/)
})
