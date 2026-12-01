import test from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { createAgent, createTabMemory, defineTool } from '../dist/index.js'

test('read results survive a turn and an action resolves the original ID even after reordering', async () => {
  const tasks = ['write', 'review']
  let opened
  const memory = { ...createTabMemory(), search() { assert.fail('Tool-only runs must skip document search') } }
  const tools = [
    defineTool({
      name: 'listTasks', kind: 'read', description: 'List overdue tasks', parameters: z.strictObject({}),
      execute: () => ({ status: 'success', message: tasks.join(', '), data: [...tasks] }),
    }),
    defineTool({
      name: 'openTask', description: 'Open a task from the previous list', parameters: z.strictObject({ index: z.number().int() }),
      available: ({ previousTool }) => previousTool?.name === 'listTasks',
      execute({ index }, { previousTool }) {
        opened = previousTool.data[index]
        return { status: 'success', message: opened }
      },
    }),
  ]
  const calls = ['CALL listTasks {}','CALL openTask {"index":0}','CALL openTask {"index":1}','PASS']
  const prompts = []
  const agent = createAgent({ memory, tools, model: { async generate(prompt) { prompts.push(prompt); return calls.shift() } } })
  const list = await agent.run('What’s overdue?')
  assert.deepEqual(list.tool.data, ['write','review'])
  tasks.reverse()
  assert.equal((await agent.run('Open the first task')).text, 'write')
  assert.equal(opened, 'write')
  assert.doesNotMatch(prompts[1], /write, review/)
  assert.equal((await agent.run('Open the second task', { session: 'other' })).tool, undefined)
  assert.equal(opened, 'write')
  assert.match((await agent.run('Unrelated question')).text, /No app tool/)
})

test('a factual question only offers read tools even with an available action', async () => {
  const agent = createAgent({
    tools: [
      defineTool({ name: 'readCount', kind: 'read', description: 'Return count', parameters: z.strictObject({}), execute() { assert.fail() } }),
      defineTool({ name: 'openTask', description: 'Open task', parameters: z.strictObject({}), execute() { assert.fail() } }),
    ],
    model: { async generate(prompt) { assert.doesNotMatch(prompt, /openTask/); return 'CALL openTask {}' } },
  })
  assert.equal((await agent.run('How many tasks?')).tool, undefined)
  assert.equal((await agent.run('Please do not open anything')).text, 'No action taken.')
  await assert.rejects(agent.run('x', {documentId:''}), /nonempty/)
})
