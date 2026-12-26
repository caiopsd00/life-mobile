import type { AlarmStatus } from '../../core/alarms/phoneAlarms';

export const permissionSteps = [
  { key: 'notifications', title: 'Notificações', action: 'Permitir notificações',
    detail: 'Mostra os lembretes e os botões de soneca e desativar.' },
  { key: 'exact', title: 'Alarmes exatos', action: 'Permitir alarmes exatos',
    detail: 'Dispara no horário certo mesmo com o Life fora da tela.' },
  { key: 'fullScreen', title: 'Tela cheia no bloqueio', action: 'Permitir tela cheia',
    detail: 'Abre o despertador com a tela bloqueada, antes da digital.' },
  { key: 'overlay', title: 'Aparecer sobre outros apps', action: 'Permitir aparecer sobre outros apps',
    detail: 'Garante a tela do despertador no bloqueio quando o Android mostra só a notificação. Na lista, escolha Life e ative.' },
  { key: 'alarmHeadsUp', title: 'Canal Despertadores', action: 'Configurar canal Despertadores',
    detail: 'Ative o canal e escolha a opção de alerta ou pop-up nas configurações do Android.' },
  { key: 'reminderChannel', title: 'Canal Lembretes da agenda', action: 'Ativar canal de lembretes',
    detail: 'Recebe as notificações dos seus compromissos.' },
  { key: 'backgroundAllowed', title: 'Atividade em segundo plano', action: 'Ajustar bateria do Life',
    detail: 'Em Bateria, retire o Life do modo Restrito. No Samsung, confira também os limites de uso em segundo plano.' },
  { key: 'microphone', title: 'Microfone do Assistente', action: 'Permitir microfone',
    detail: 'Converte sua fala em texto no aparelho, para você revisar antes de enviar.' },
] as const;
export type PermissionKey = (typeof permissionSteps)[number]['key'];
export type SetupStatus = AlarmStatus & { microphone: boolean | null };

export function isPermissionPending(status: SetupStatus, key: PermissionKey) {
  return status[key] !== true && status[key] !== null;
}

export function nextPermission(status: SetupStatus) {
  return permissionSteps.find(step => isPermissionPending(status, step.key));
}

export function permissionAfterGrant(status: SetupStatus, requested: PermissionKey) {
  return !isPermissionPending(status, requested) ? nextPermission(status)?.key : undefined;
}
