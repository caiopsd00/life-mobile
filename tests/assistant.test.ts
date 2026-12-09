import { describe, expect, it } from 'vitest';
import { interpretResponse, responseTools } from '../src/chatgpt/event-tool';
import { readCompletedResponse } from '../src/chatgpt/stream';

const context = { id: 'app-generated', calendarId: 'selected-locally', zone: 'America/Sao_Paulo' };
const args = { title: 'Dentista', startDay: '2027-05-03', endDay: '2027-05-03', startTime: '09:30', endTime: '10:15', allDay: false, location: null, description: 'Levar exames' };
const call = (value = args, name = 'create_event') => ({ type: 'function_call', namespace: 'life', name, status: 'completed', arguments: JSON.stringify(value) });
const completed = (output: unknown[]) => `data: ${JSON.stringify({ type: 'response.completed', response: { status: 'completed', output } })}\r\n\r\n`;
function stream(text: string, chunkSize = 13) {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({ start(controller) {
    for (let offset = 0; offset < bytes.length; offset += chunkSize) controller.enqueue(bytes.subarray(offset, offset + chunkSize));
    controller.close();
  } });
}

describe('ferramenta de criação do LangChain', () => {
  it('exporta uma única ferramenta para o modelo', () => {
    expect(responseTools).toHaveLength(1);
    expect(responseTools[0].tools.map(t => t.name)).toEqual(['create_event']);
  });
  it('prepara um evento simples com ID e agenda escolhidos localmente', async () => {
    const result = await interpretResponse([call()], context);
    expect(result.draft).toMatchObject({ id: context.id, calendarId: context.calendarId, zone: context.zone, title: 'Dentista', description: 'Levar exames', kind: 'event', mode: 'silent', offsets: [], frequency: 'none', guests: '' });
  });
  it('aceita dia inteiro com os horários vazios', async () => {
    const result = await interpretResponse([{ ...call(), arguments: JSON.stringify({ ...args, allDay: true, startTime: null, endTime: null }) }], context);
    expect(result.draft).toMatchObject({ allDay: true, mode: 'silent' });
  });
  it('não aceita edição, ferramentas em lote ou parâmetros extras', async () => {
    await expect(interpretResponse([call(args, 'delete_event')], context)).rejects.toThrow(/um evento/);
    await expect(interpretResponse([call(), call()], context)).rejects.toThrow(/um evento/);
    await expect(interpretResponse([call(args, 'create_event'), { type: 'web_search_call' }], context)).rejects.toThrow(/um evento/);
    await expect(interpretResponse([{ ...call(), namespace: 'outro' }], context)).rejects.toThrow(/um evento/);
    await expect(interpretResponse([call({ ...args, calendarId: 'trocar', mode: 'alarm' } as typeof args)], context)).rejects.toThrow(/Confirme/);
  });
  it('rejeita horário inexistente no fuso e término anterior ao início', async () => {
    await expect(interpretResponse([call({ ...args, endTime: '09:00' })], context)).rejects.toThrow(/término/);
    await expect(interpretResponse([call({ ...args, startDay: '2027-03-14', endDay: '2027-03-14', startTime: '02:30', endTime: '04:00' })], { ...context, zone: 'America/New_York' })).rejects.toThrow(/Confirme/);
  });
  it('uma mensagem pedindo informações não cria rascunho', async () => {
    expect(await interpretResponse([{ type: 'message', content: [{ type: 'output_text', text: 'Qual horário?' }] }], context)).toEqual({ reply: 'Qual horário?' });
  });
});

describe('stream do ChatGPT', () => {
  it('lê apenas o resultado final e preserva caracteres quebrados entre blocos', async () => {
    const output = [call({ ...args, title: 'Reunião de revisão' })];
    expect(await readCompletedResponse(stream(`: keep-alive\n\ndata: {"type":"response.output_item.done"}\n\n${completed(output)}`, 1))).toEqual(output);
  });
  it('rejeita item parcial, falha do provedor e final sem estado completo', async () => {
    await expect(readCompletedResponse(stream(`data: ${JSON.stringify({ type: 'response.output_item.done', item: call() })}\n\n`))).rejects.toThrow(/antes da resposta/);
    await expect(readCompletedResponse(stream('data: {"type":"response.failed"}\n\n'))).rejects.toThrow(/não concluiu/);
    await expect(readCompletedResponse(stream('data: {"type":"response.completed","response":{"status":"incomplete","output":[]}}\n\n'))).rejects.toThrow(/evento válido/);
  });
});
