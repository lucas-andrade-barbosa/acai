// Stands in for whisper-server: same arguments, same answers. ACAI_TEST_WHISPER picks how it behaves.
import { createServer } from 'node:http'
const arg = (name) => process.argv[process.argv.indexOf(name) + 1]
const mode = process.env.ACAI_TEST_WHISPER ?? ''
if (mode === 'no-gpu' && !process.argv.includes('-ng')) { console.error('vulkan: driver failed'); process.exit(3) }
let asked = 0
const gpu = !process.argv.includes('-ng')
if (gpu && mode !== 'no-card') console.error('whisper_backend_init_gpu: using Vulkan0 backend')
// as on a Mac, where a library that helps the processor is a backend too
console.error('whisper_backend_init: using BLAS backend')
if (mode === 'chatty') console.error('ggml_metal_library_compile_pipeline: compiled\n'.repeat(200))
// the real server ends on request only once it has read what it is reading
if (mode === 'deaf') process.on('SIGTERM', () => undefined)
createServer((req, res) => {
  if (req.method !== 'POST') return res.end('ok')
  const parts = []
  req.on('data', (d) => parts.push(d)).on('end', () => {
    const text = Buffer.concat(parts).toString('latin1')
    // the first use of the card, before anyone's words
    if (/name="vad"\r\n\r\nfalse/.test(text)) {
      if (mode === 'first-hangs') return
      if (mode === 'first-crashes') process.exit(5)
      return res.end('{"text":""}')
    }
    if (mode === 'dies-once' && !process.argv.includes('-again') && asked++ === 1) process.exit(1)
    if (mode === 'gpu-crashes' && gpu) process.exit(5)
    if (mode === 'crashes') process.exit(6)
    if (mode === 'gpu-hangs' && gpu) return
    const body = text
    const field = (name) => new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)`).exec(body)?.[1]
    res.setHeader('content-type', 'application/json')
    if (mode === 'long') return res.end(JSON.stringify({ detected_language: 'portuguese', segments: (field('split_on_word') === 'true' ? [' precisamos da assinatura', ' antes do fim do mês'] : [' precisamos da assin', 'atura antes do fim do mês']).map((text, i) => ({ start: i, end: i + 1, text })) }))
    res.end(JSON.stringify({ detected_language: 'portuguese', segments: [
      { start: 0, end: 1, text: ` língua ${field('language')}, feixe ${field('beam_size') ?? 'padrão'}`, avg_logprob: -0.2, no_speech_prob: 0.01 },
      { start: 1, end: 2, text: ' Obrigado por assistir!', avg_logprob: -0.3, no_speech_prob: 0.2 },
    ] }))
  })
}).listen(Number(arg('--port')), '127.0.0.1')
