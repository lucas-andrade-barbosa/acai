import type { Http } from '../../lib/http'

const TOOLS = [
  { name: 'find_tasks', title: 'Procurar tarefas', description: 'Finds tasks that contain some words.', inputSchema: { type: 'object', properties: { words: { type: 'string', description: 'the words to look for' } }, required: ['words'] }, annotations: { readOnlyHint: true } },
  { name: 'create_task', title: 'Criar tarefa', description: 'Creates a task.', inputSchema: { type: 'object', properties: { title: { type: 'string', description: 'what is to be done' } }, required: ['title'] }, annotations: { readOnlyHint: false } },
]
/** In demo runs no server is reached: this one answers for every address. */
export const standIn: Http = async (_url, init) => {
  const { id, method, params } = JSON.parse(String(init?.body)) as { id: number; method: string; params: { name?: string; arguments?: Record<string, unknown> } }
  const text = params.name === 'create_task' ? `Created: ${String(params.arguments?.title)}` : '1. Enviar a proposta (sexta-feira)\n2. Revisar o contrato (segunda-feira)'
  return Response.json({ jsonrpc: '2.0', id, result: method === 'tools/list' ? { tools: TOOLS } : { content: [{ type: 'text', text }] } })
}
