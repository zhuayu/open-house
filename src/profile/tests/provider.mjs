/** Only preloaded into isolated test children. No transport leaves the process. */
import assert from 'node:assert/strict'

let calls = 0
globalThis.fetch = async (url, options) => {
  assert.equal(String(url), 'http://127.0.0.1:1/test/v1/messages')
  const request = JSON.parse(options.body)
  const text = JSON.stringify(request.messages)
  if (process.env.SCENARIO === 'resume') assert.match(text, /First question/)
  const writing = calls++ === 0 && ['write', 'escape', 'large'].includes(process.env.SCENARIO)
  const path = process.env.SCENARIO === 'escape' ? '../outside.html' : 'site/index.html'
  const content = process.env.SCENARIO === 'large' ? 'a'.repeat(1100000) : '<h1>Open House</h1>'
  const block = writing
    ? { type: 'tool_use', id: 'write_1', name: 'write', input: { file_path: path, content } }
    : { type: 'text', text: 'Fixture response' }
  const frames = [
    { type: 'message_start', message: { id: 'mock-' + calls, model: request.model, usage: { input_tokens: 3, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: writing ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 8 } },
    { type: 'message_stop' },
  ]
  if (process.env.SCENARIO === 'midstream') {
    return new Response(new ReadableStream({
      start(controller) {
        const part = frames.slice(0, 2).map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('')
        controller.enqueue(new TextEncoder().encode(part))
        options.signal.addEventListener('abort', () => controller.error(new Error('Cancelled')), { once: true })
      },
    }), { headers: { 'content-type': 'text/event-stream' } })
  }
  return new Response(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })
}
