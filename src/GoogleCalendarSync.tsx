import { DateTime } from 'luxon';
import { useEffect, useRef, useState } from 'react';
import { ScrollView } from 'react-native';
import { Button, ConfirmDialog, ErrorLabel, Section, Txt, s } from './ui';
import { connectGoogle, disconnectGoogle, googleCalendarAvailable, googleCreationAvailable, googlePeopleAvailable, setGoogleCreationPermission, setGooglePeopleAccess, syncGoogleCalendars, type GoogleSyncResult } from './googleCalendar/sync';
import { isWorkspaceAccount } from './googleCalendar/create';
import { listGoogleAccounts, type GoogleConnection } from './storage';
import { errorMessage } from './text';

export function GoogleCalendarSync({ revision, updated }: { revision: number; updated: () => void }) {
  const [accounts, setAccounts] = useState<GoogleConnection[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [feedback, setFeedback] = useState<string>();
  const pending = useRef(false);
  const [disconnectEmail, setDisconnectEmail] = useState<string>();

  useEffect(() => {
    let disposed = false;
    void listGoogleAccounts().then(accounts => { if (!disposed) setAccounts(accounts); }).catch(() => {
      if (!disposed) setError('Não foi possível abrir as conexões do Google Agenda.');
    });
    return () => { disposed = true; };
  }, [revision]);

  const run = async (job: () => Promise<GoogleSyncResult | null>, disconnected = false, success?: string) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true); setError(undefined); setFeedback(undefined);
    try {
      const result = await job();
      if (result?.changed || disconnected) updated();
      setAccounts(await listGoogleAccounts());
      if (disconnected) setFeedback('Conta desconectada. A última cópia continua no aparelho.');
      else if (result?.problems) setFeedback('Confira o erro na conta abaixo.');
      else if (result) setFeedback(success ?? 'Google Agenda atualizado.');
      else setFeedback('A autorização do Google foi cancelada.');
    } catch (error) {
      setError(errorMessage(error, 'Não foi possível atualizar o Google Agenda.'));
    } finally { pending.current = false; setBusy(false); }
  };
  return <ScrollView contentContainerStyle={s.body}>
    <Txt muted>O Life abre com a cópia salva no aparelho e tenta atualizar as contas conectadas em segundo plano enquanto o app está em uso.</Txt>
    {!googleCalendarAvailable ? <Section title="Conexão no Android">
      <Txt muted>Para autorizar o Google, abra o Life em um build de desenvolvimento com o módulo Android.</Txt>
    </Section> : <>
      <Button title="Conectar conta Google" icon="add" busy={busy} onPress={() => void run(() => connectGoogle())} />
      {accounts.length > 0 && <Button title="Sincronizar agora" variant="secondary" icon="sync-outline" busy={busy} onPress={() => void run(syncGoogleCalendars)} />}
      {accounts.map(account => <Section title={account.email} key={account.email}>
        {account.syncedAt && <Txt muted size={13}>Última atualização {DateTime.fromMillis(account.syncedAt).setLocale('pt-BR').toLocaleString(DateTime.DATETIME_SHORT)}</Txt>}
        <ErrorLabel message={account.problem ?? undefined} />
        {!googleCreationAvailable && <Txt muted size={13}>Atualize o build Android do Life para habilitar o envio de eventos.</Txt>}
        {googleCreationAvailable && <><Txt muted size={13}>{account.canCreate ? 'Envio de novos eventos ativado.' : 'A leitura da agenda está ativada. Autorize o envio para criar eventos no Google pelo Life.'}</Txt>
        <Button title={account.canCreate ? 'Pausar envios' : 'Permitir criar eventos'} variant="secondary" busy={busy}
          onPress={() => void run(() => setGoogleCreationPermission(account.email, !account.canCreate))} />
        {account.canCreate === 1 && account.problem && <Button title="Autorizar envio novamente" variant="secondary" busy={busy}
          onPress={() => void run(() => setGoogleCreationPermission(account.email, true))} />}</>}
        {googlePeopleAvailable && <>
          <Button title={account.contactsEnabled ? 'Desativar busca nos contatos' : 'Autorizar Contatos do Google'}
            icon="people-outline" variant="secondary" busy={busy}
            onPress={() => void run(() => setGooglePeopleAccess(account.email, 'contacts', !account.contactsEnabled), false,
              account.contactsEnabled ? 'Busca nos contatos desativada.' : 'Busca nos contatos ativada.')} />
          {isWorkspaceAccount(account.email) && <Button title={account.directoryEnabled ? 'Desativar busca no diretório' : 'Autorizar diretório da organização'}
            icon="business-outline" variant="secondary" busy={busy}
            onPress={() => void run(() => setGooglePeopleAccess(account.email, 'directory', !account.directoryEnabled), false,
              account.directoryEnabled ? 'Busca no diretório desativada.' : 'Busca no diretório ativada.')} />}
        </>}
        {account.problem && <Button title="Autorizar novamente" variant="secondary" busy={busy} onPress={() => void run(() => connectGoogle(account.email))} />}
        <Button title="Desconectar" variant="secondary" busy={busy} onPress={() => setDisconnectEmail(account.email)} />
      </Section>)}
    </>}
    <ErrorLabel message={error} />
    {feedback && <Txt>{feedback}</Txt>}
    {disconnectEmail && <ConfirmDialog title="Desconectar conta?"
      description={`O Life para de atualizar ${disconnectEmail} e mantém a última cópia no aparelho.`}
      confirmLabel="Desconectar" danger icon="unlink-outline" close={() => setDisconnectEmail(undefined)}
      confirm={() => void run(async () => { await disconnectGoogle(disconnectEmail); return null; }, true)} />}
  </ScrollView>;
}
