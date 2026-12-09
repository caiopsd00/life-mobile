export async function readCompletedResponse(body: ReadableStream<Uint8Array>): Promise<unknown[]> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let bytes = 0;
  function consume(frame: string): unknown[] | undefined {
    const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n');
    if (!data || data === '[DONE]') return undefined;
    let event: { type?: string; response?: { output?: unknown; status?: string } };
    try { event = JSON.parse(data); }
    catch { throw new Error('A resposta do ChatGPT veio incompleta. Nada foi salvo.'); }
    if (event.type === 'response.failed' || event.type === 'response.incomplete' || event.type === 'error') throw new Error('O ChatGPT não concluiu o pedido. Nada foi salvo.');
    if (event.type !== 'response.completed') return undefined;
    if (!Array.isArray(event.response?.output) || (event.response.status && event.response.status !== 'completed')) throw new Error('O ChatGPT não devolveu um evento válido.');
    return event.response.output;
  }
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 524_288) throw new Error('A resposta excedeu o limite desta ação. Nada foi salvo.');
      pending += decoder.decode(chunk.value, { stream: true });
      let match: RegExpExecArray | null;
      while ((match = /\r?\n\r?\n/.exec(pending))) {
        const output = consume(pending.slice(0, match.index));
        if (output) return output;
        pending = pending.slice(match.index + match[0].length);
      }
    }
    const last = consume(pending + decoder.decode());
    if (last) return last;
    throw new Error('A conexão terminou antes da resposta completa. Nada foi salvo.');
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}
