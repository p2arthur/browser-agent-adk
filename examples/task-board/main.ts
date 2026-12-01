import { createAgent, defineTool, webInference } from '@p2arthur/browser-agent-adk'
import { z } from 'zod'

const el = (id: string) => document.getElementById(id)!
const dayStart = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d }
function due(offset: number) {
  const date = dayStart()
  date.setDate(date.getDate() + offset)
  return date
}
const tasks = [
  { id: 'brief', title: 'Review the launch brief', details: 'Check the release date and approve the final scope.', due: due(-3), done: false },
  { id: 'qa', title: 'Send the QA notes', details: 'Share the mobile test findings with the release team.', due: due(-1), done: false },
  { id: 'demo', title: 'Record the product demo', details: 'Walk through the new onboarding flow.', due: due(2), done: false },
]
for (const task of tasks) {
  const row = document.createElement('label')
  row.className = 'task'
  const check = document.createElement('input')
  check.type = 'checkbox'
  check.onchange = () => { task.done = check.checked }
  const title = document.createElement('span')
  title.textContent = task.title
  const date = document.createElement('small')
  date.textContent = task.due.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  row.append(check, title, date)
  el('tasks').append(row)
}

const statusFilter = z.enum(['overdue', 'open'])
const listedTasks = z.object({ status: statusFilter, items: z.array(z.object({ id: z.string(), title: z.string() })) })
function matches(task: typeof tasks[number], status: z.infer<typeof statusFilter>) {
  return !task.done && (status === 'open' || task.due < dayStart())
}
const listTasks = defineTool({
  name: 'listTasks', kind: 'read', description: 'List overdue tasks or all open tasks, oldest due date first.',
  parameters: z.strictObject({ status: statusFilter.default('overdue') }),
  examples: [{ request: 'Which tasks are late?', args: { status: 'overdue' } }, { request: 'List all unfinished work.', args: { status: 'open' } }],
  execute({ status }) {
    const items = tasks.filter(t => matches(t, status)).sort((a, b) => +a.due - +b.due)
      .map(({ id, title }) => ({ id, title }))
    return { status: 'success', data: { status, items }, message: items.map((t, i) => `${i + 1}. ${t.title}`).join('\n') || `No ${status} tasks.` }
  },
})
const openTask = defineTool({
  name: 'openTask', description: 'Open the task at the requested one-based position in the previous list.',
  parameters: z.strictObject({ position: z.number().int().positive() }),
  examples: [{ request: 'Show the second item.', args: { position: 2 } }],
  available: ({ previousTool }) => previousTool?.name === 'listTasks' && previousTool.status === 'success',
  execute({ position }, { previousTool }) {
    const list = listedTasks.safeParse(previousTool?.data)
    const id = list.success && list.data.items[position - 1]?.id
    const task = list.success && tasks.find(t => t.id === id && matches(t, list.data.status))
    if (!task) return { status: 'blocked', message: 'That item is unavailable. Ask for the task list again.' }
    el('title').textContent = task.title
    el('description').textContent = task.details
    el('detail').hidden = false
    el('detail').focus()
    return { status: 'success', message: `Opened ${task.title}.` }
  },
})
const model = webInference(undefined, e => {
  el('status').textContent = e.stage === 'download' ? `Loading model · ${Math.round(e.loadedBytes / 1e6)} MB` : 'Starting local inference…'
})
const agent = createAgent({ model, tools: [listTasks, openTask] })
const question = el('question') as HTMLInputElement
const button = el('ask') as HTMLButtonElement
document.querySelector('form')!.onsubmit = async event => {
  event.preventDefault()
  if (button.disabled || !question.value.trim()) return
  button.disabled = true
  el('status').textContent = 'Checking the board…'
  try {
    const turn = await agent.run(question.value)
    const article = document.createElement('article')
    const q = document.createElement('strong')
    q.textContent = turn.question
    const answer = document.createElement('p')
    answer.textContent = turn.text
    article.append(q, answer)
    el('turns').append(article)
    question.value = ''
    el('status').textContent = ''
  } catch (error) {
    el('status').textContent = error instanceof Error ? error.message : 'The request failed.'
  } finally { button.disabled = false }
}
