import type { StepResult, ToolCall } from '../../core/assistant/stream';

/** A model step that only answers with text. */
export const reply = (text: string, extra: Partial<StepResult> = {}): StepResult =>
  ({ text, reasoning: '', calls: [], message: { role: 'assistant', content: text }, ...extra });

/** A model step that calls tools, as the stream reader returns it. */
export const calling = (...calls: ToolCall[]): StepResult => ({
  text: '', reasoning: '', calls,
  message: { role: 'assistant', content: null, tool_calls: calls.map(call => ({ id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.arguments } })) },
});

/** One Server-Sent Events frame of a chat completion. */
export const frame = (chunk: unknown) => `data: ${JSON.stringify(chunk)}\n\n`;
export const delta = (value: Record<string, unknown>, finish: string | null = null) => frame({ choices: [{ delta: value, finish_reason: finish }] });
export function stream(text: string, chunkSize = 13) {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({ start(controller) {
    for (let offset = 0; offset < bytes.length; offset += chunkSize) controller.enqueue(bytes.subarray(offset, offset + chunkSize));
    controller.close();
  } });
}
