import type {StreamChunk} from '@deepseek-ai/dsh-llm';

/** Treat only actual model content as delivery, including the first useful tool argument. */
export function hasModelOutput(chunk: StreamChunk): boolean {
  return (
    ((chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') && !!chunk.text) ||
    (chunk.type === 'tool-call-delta' && !!chunk.argumentsDelta) ||
    (chunk.type === 'block-end' &&
      (chunk.block.type === 'tool-call'
        ? !!chunk.block.name
        : (chunk.block.type === 'text' || chunk.block.type === 'reasoning') && !!chunk.block.text))
  );
}
