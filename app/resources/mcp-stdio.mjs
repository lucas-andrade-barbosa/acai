/**
 * Joins an assistant that talks to programs over stdin and stdout to the address where Açaí answers on this computer.
 * Every line in is one message for Açaí, and every line out is one answer. Açaí has to be open.
 */
import { createInterface } from 'node:readline'

const { ACAI_MCP_URL: url, ACAI_MCP_TOKEN: token } = process.env
let version

async function pass(line) {
  let message
  try { message = JSON.parse(line) } catch { return }
  let answer, wrong = 'Açaí is not open on this computer, or its connection for assistants is turned off.'
  try {
    const reply = await fetch(url, {
      method: 'POST', redirect: 'error',
      // a connection kept from before may be gone by now, and that would look as if Açaí were closed
      headers: { connection: 'close', 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}`, ...(version ? { 'mcp-protocol-version': version } : {}) },
      body: JSON.stringify(message),
    })
    const text = await reply.text()
    const body = text ? JSON.parse(text) : null
    if (body?.jsonrpc) answer = body
    else if (reply.status === 401) wrong = 'Açaí no longer accepts this key. Add this program again in the settings of Açaí and copy the new text.'
    else if (body?.error?.message) wrong = body.error.message
    if (message.method === 'initialize') version = body?.result?.protocolVersion
  } catch { /* nobody answered */ }
  // only what has an id waits for an answer
  if (message.id !== undefined && message.method) process.stdout.write(`${JSON.stringify(answer ?? { jsonrpc: '2.0', id: message.id, error: { code: -32000, message: wrong } })}\n`)
}

createInterface({ input: process.stdin }).on('line', (line) => { if (line.trim()) void pass(line) })
