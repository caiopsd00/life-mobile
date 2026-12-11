import type { AssistantAction } from './actions';
import type { Entry } from '../model';

export const chatWindow = 8;
export const maxChatText = 4000;
export const maxChatReply = 5000;
export const maxChatSummary = 5000;
export const maxAttachmentBytes = 2 * 1024 * 1024;
export const maxAttachments = 3;

export type ChatScope = { profile: string; account: string };
export type Attachment = { key: string; name: string; mime: string; kind: 'image' | 'file'; size: number };
export type ToolFailureCode = 'MISSING_FIELDS' | 'INVALID_INPUT' | 'INVALID_ACTION' | 'TOOL_RUNTIME';
export type ToolTrace = { name: string; input: unknown; output: { ok: boolean; message: string; code?: ToolFailureCode; missing?: string[]; event?: {
  title: string; startDay: string; endDay: string; startTime: string; endTime: string; allDay: boolean;
} } };
export type Proposal = { entry: Entry; state: 'pending' | 'saved' | 'discarded' };
export type UserMessage = { role: 'user'; text: string; attachments: Attachment[]; dictated?: boolean };
export type AssistantMessage = {
  role: 'assistant'; text: string; status: 'pending' | 'complete' | 'error';
  reasoning?: string; traces?: ToolTrace[]; proposal?: Proposal; action?: AssistantAction; error?: string;
};
export function pendingAssistantAction(message: AssistantMessage): AssistantAction | undefined {
  if (message.action) return message.action.state === 'pending' ? message.action : undefined;
  return message.proposal?.state === 'pending'
    ? { kind: 'event', operation: 'create', selector: {}, state: 'pending', entry: message.proposal.entry } : undefined;
}

export type Message = UserMessage | AssistantMessage;
export type ChatMessage = Message & { id: number; at: number };
export type ChatMemory = { summary: string; through: number };

export function explainToolFailure(trace: ToolTrace): { code?: ToolFailureCode; message: string } | undefined {
  const result = trace.output;
  if (result.ok) return undefined;
  // Recognize the old error in conversations saved before the Android fix.
  if (!result.code && /cannot read (?:property|properties).*includes/i.test(result.message)) {
    return { code: 'TOOL_RUNTIME', message: 'A ferramenta recebeu o pedido, mas uma incompatibilidade do Life no Android impediu a prévia. Tente enviar o mesmo pedido novamente nesta versão.' };
  }
  return { code: result.code, message: result.message };
}

export function contextText(message: Message): string {
  if (message.role === 'user') {
    const names = message.attachments.map(attachment => attachment.name);
    return [message.text, names.length ? `Anexos desta mensagem: ${names.join(', ')}` : ''].filter(Boolean).join('\n');
  }
  const proposal = message.proposal;
  const outcome = proposal ? [
    `Resultado no Life: proposta ${{ pending: 'aguardando confirmação', saved: 'confirmada e salva pelo usuário', discarded: 'descartada pelo usuário' }[proposal.state]}.`,
    `${proposal.entry.title}, ${proposal.entry.startDay} ${proposal.entry.startTime} até ${proposal.entry.endDay} ${proposal.entry.endTime}${proposal.entry.allDay ? ' (dia inteiro)' : ''}.`,
  ].join(' ') : '';
  const action = message.action;
  const actionStatus = action ? `Estado da ação no Life: ${{
    pending: 'aguardando confirmação', confirmed: 'confirmada e executada', denied: 'negada pelo usuário',
  }[action.state]}.` : '';
  const failures = message.traces?.flatMap(trace => {
    const failure = explainToolFailure(trace);
    return failure ? [`Resultado da ferramenta ${trace.name} no Life: ${failure.message}`] : [];
  }) ?? [];
  return [message.text, outcome, actionStatus, ...failures].filter(Boolean).join('\n');
}
