/** Start an Anthropic SSE reply on a fixture HTTP response. The caller owns request handling and fault timing. */
export function beginAnthropicReply(response, id, options = {}) {
  const { model, inputTokens, stopFields } = { model: 'fixture', inputTokens: 20, stopFields: { stop_reason: null }, ...options };
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const event = (type, data = {}) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  event('message_start', { message: { id, type: 'message', role: 'assistant', model,
    content: [], ...stopFields, usage: { input_tokens: inputTokens, output_tokens: 0 } } });

  function block(index, contentBlock, delta) {
    event('content_block_start', { index, content_block: contentBlock });
    if (delta !== undefined) event('content_block_delta', { index, delta });
    event('content_block_stop', { index });
  }
  return {
    event,
    text(text, streamed = false) {
      block(0, { type: 'text', text: streamed ? '' : text }, streamed ? { type: 'text_delta', text } : undefined);
    },
    blocks(items) {
      items.forEach((item, index) => {
        if (item.type === 'tool_use') {
          block(index, { ...item, input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify(item.input) });
        } else block(index, item);
      });
    },
    finish(stopReason, outputTokens, stopFields = { stop_sequence: null }) {
      event('message_delta', { delta: { stop_reason: stopReason, ...stopFields }, usage: { output_tokens: outputTokens } });
      event('message_stop');
      response.end();
    },
  };
}
