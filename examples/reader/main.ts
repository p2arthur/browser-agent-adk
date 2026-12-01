import './style.css'
import { createAgent, createBrowserMemory, defineTool, webInference, type Turn } from '@p2arthur/browser-agent-adk'
import { getDocument, GlobalWorkerOptions, type PDFDocumentLoadingTask, type PDFDocumentProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { openDB } from 'idb'
import { z } from 'zod'

GlobalWorkerOptions.workerSrc = workerUrl
const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const status = byId('status')
const input = byId<HTMLInputElement>('file')
const message = byId<HTMLTextAreaElement>('message')
const transcript = byId('turns')
const stop = byId<HTMLButtonElement>('stop')
const memory = createBrowserMemory('margin-evidence-v1')
const shelf = openDB('margin-reader-v1', 1, { upgrade(db) { db.createObjectStore('reader') } })
let active: { task: PDFDocumentLoadingTask; pdf: PDFDocumentProxy; id: string; title: string; pages: string[] } | undefined
let visible = 0
let busy = false
let controller: AbortController | undefined

function controls() {
  for (const id of ['ask', 'import']) byId<HTMLButtonElement>(id).disabled = busy || (id === 'ask' && !active)
  byId<HTMLButtonElement>('prev').disabled = busy || visible <= 1
  byId<HTMLButtonElement>('next').disabled = busy || !active || visible >= active.pdf.numPages
  for (const button of transcript.querySelectorAll('button')) button.disabled = busy
  stop.hidden = !controller
}

async function showPage(n: number) {
  if (!active || !Number.isInteger(n) || n < 1 || n > active.pdf.numPages) throw new Error('That page is unavailable.')
  const page = await active.pdf.getPage(n)
  const viewport = page.getViewport({ scale: 1 })
  const scale = Math.min(1400 / viewport.width, 1800 / viewport.height, 2)
  const view = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.id = 'paper'
  canvas.setAttribute('aria-label', `Page ${n} of ${active.title}`)
  canvas.width = Math.ceil(view.width)
  canvas.height = Math.ceil(view.height)
  await page.render({ canvas, viewport: view }).promise
  byId('paper').replaceWith(canvas)
  byId('pages').textContent = `${n} / ${active.pdf.numPages}`
  byId('accessible').textContent = active.pages[n - 1]
  document.querySelector('figure')!.scrollTop = 0
  visible = n
  controls()
}

const goToPage = defineTool({
  name: 'goToPage',
  description: 'When asked to go to or show the page supporting the previous answer, display its citation. Use source 1 for the first citation.',
  parameters: z.strictObject({ source: z.number().int().positive() }),
  examples: [{ request: 'Show the page for your last answer.', args: { source: 1 } }],
  available: ctx => ctx.sources.length > 0,
  async execute({ source }, ctx) {
    const passage = ctx.sources[source - 1]
    if (!passage || passage.documentId !== active?.id) return { status: 'blocked', message: 'That citation is unavailable in this PDF.' }
    await showPage(passage.page)
    return { status: 'success', message: `Showing page ${passage.page} of ${passage.title}.` }
  },
})
const model = webInference(undefined, event => {
  status.textContent = event.stage === 'download' ? `Loading Qwen · ${Math.round(event.loadedBytes / 1e6)} / ${Math.round(event.totalBytes / 1e6)} MB` :
    event.stage === 'ready' ? 'Reading on this device…' : 'Starting WebGPU…'
})
const agent = createAgent({ model, memory, tools: [goToPage] })

function display(turn: Turn) {
  const row = document.createElement('article')
  const q = document.createElement('strong')
  q.textContent = turn.question
  const a = document.createElement('p')
  a.textContent = turn.text
  row.append(q, a)
  for (const source of turn.sources) {
    const open = document.createElement('button')
    open.textContent = `Page ${source.page} · ${source.title}`
    open.title = source.text
    open.onclick = () => void work(() => showPage(source.page))
    row.append(open)
  }
  transcript.append(row)
  transcript.scrollTop = transcript.scrollHeight
}

async function read(file: File) {
  if (file.size > 10 * 1024 * 1024) throw new Error('Choose a PDF smaller than 10 MB.')
  const data = await file.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  const id = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
  const task = getDocument({ data, useSystemFonts: true })
  const pdf = await task.promise
  const previous = active
  try {
    let length = 0
    const pages: string[] = []
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i)
      const content = await page.getTextContent()
      const text = content.items.map(item => 'str' in item ? item.str : '').join(' ')
      pages.push(text)
      length += text.length
      if (length > 120000) throw new Error('Choose a PDF with fewer than 120,000 characters.')
      page.cleanup()
    }
    await memory.index({ id, title: file.name, pages })
    const history = await memory.history('default', id)
    active = { task, pdf, id, title: file.name, pages }
    await showPage(1)
    byId('title').textContent = file.name
    transcript.replaceChildren()
    history.forEach(display)
  } catch (error) {
    active = previous
    await task.destroy()
    throw error
  }
  await previous?.task.destroy()
  await (await shelf).put('reader', file, 'last-file')
}

async function work(action: () => Promise<void>) {
  if (busy) return
  busy = true
  controls()
  status.textContent = 'Working…'
  try { await action(); status.textContent = 'Ready' }
  catch (error) { status.textContent = controller?.signal.aborted ? 'Stopped.' : error instanceof Error ? error.message : 'Could not complete the request.' }
  finally { controller = undefined; busy = false; controls() }
}

byId('import').onclick = () => input.click()
input.onchange = () => { const file = input.files?.[0]; input.value = ''; if (file) void work(() => read(file)) }
byId('prev').onclick = () => void work(() => showPage(visible - 1))
byId('next').onclick = () => void work(() => showPage(visible + 1))
stop.onclick = () => controller?.abort()
document.querySelector('form')!.onsubmit = event => {
  event.preventDefault()
  const question = message.value.trim()
  if (!active || !question) return
  const documentId = active.id
  void work(async () => {
    controller = new AbortController()
    controls()
    const turn = await agent.run(question, { documentId, signal: controller.signal })
    display(turn)
    if (message.value.trim() === question) message.value = ''
  })
}
void work(async () => {
  const file: File | undefined = await (await shelf).get('reader', 'last-file')
  if (file) return read(file)
  const name = 'bracken-sound-archive-loan.pdf'
  const response = await fetch(import.meta.env.BASE_URL + name)
  if (!response.ok) throw new Error('Open a PDF to begin.')
  await read(new File([await response.blob()], name, { type: 'application/pdf' }))
})
