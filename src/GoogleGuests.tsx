import { useEffect, useMemo, useRef, useState } from 'react';
import { Image, Linking, Pressable, View } from 'react-native';
import type { GoogleAttendee, GooglePerson } from './googleCalendar/api';
import { guestEmails, isGuestEmail, matchGuestSuggestions, mergeSuggestions, type ContactSuggestion } from './googleCalendar/people';
import type { GoogleEventDetails } from './googleCalendar/projection';
import { googlePeopleAvailable, searchGooglePeople, setGooglePeopleAccess } from './googleCalendar/sync';
import { listGoogleAccounts } from './storage';
import { errorMessage } from './text';
import { alarmDuration } from './AlarmSettings';
import type { GuestPermissions } from './model';
import { Button, Chip, ErrorLabel, Field, Icon, IconButton, Toggle, Txt, s, useTheme } from './ui';

const pageSize = 8;
const attendeeStatus: Record<string, string> = {
  needsAction: 'Aguardando resposta', declined: 'Recusou', tentative: 'Talvez', accepted: 'Aceitou',
};

function GuestAvatar({ person }: { person: ContactSuggestion }) {
  const t = useTheme();
  const [failedPhoto, setFailedPhoto] = useState<string>();
  const initials = (person.name?.trim() || person.email.split('@')[0] || '?').split(/\s+/).slice(0, 2)
    .map(word => Array.from(word)[0]).join('').toLocaleUpperCase();
  return <View accessible={false} style={{ width: 32, height: 32, borderRadius: 16, overflow: 'hidden',
    backgroundColor: t.tint, alignItems: 'center', justifyContent: 'center' }}>
    {person.photo && person.photo !== failedPhoto
      ? <Image source={{ uri: person.photo }} style={{ width: 32, height: 32 }} onError={() => setFailedPhoto(person.photo)} />
      : <Txt color={t.accent} bold size={12}>{initials}</Txt>}
  </View>;
}

function GuestIdentity({ person, note }: { person: ContactSuggestion; note?: string }) {
  return <>
    <GuestAvatar person={person} />
    <View style={{ flex: 1, minWidth: 0 }}>
      <Txt bold size={14} lines={1}>{person.name || person.email}</Txt>
      {!!person.name && <Txt muted size={12} lines={1}>{person.email}</Txt>}
      {!!note && <Txt muted size={12}>{note}</Txt>}
    </View>
  </>;
}

export function GoogleGuestPicker({ account, guests, savedContacts, localContacts, query, onChange, onQuery, onResolve, optional, onOptional, permissions, onPermissions }: {
  account?: string; guests: string; query: string; localContacts: ContactSuggestion[]; savedContacts?: ContactSuggestion[];
  onChange: (guests: string, contacts: ContactSuggestion[]) => void; onQuery: (query: string) => void;
  onResolve: (contacts: ContactSuggestion[]) => void;
  /** Guests marked optional and what guests may do, as Google Agenda lets the organizer choose. */
  optional?: string[]; onOptional?: (emails: string[]) => void;
  permissions?: GuestPermissions; onPermissions?: (permissions: GuestPermissions) => void;
}) {
  const [remote, setRemote] = useState<{ query: string; account: string; people: ContactSuggestion[] }>();
  const [permission, setPermission] = useState<{ account: string; enabled: boolean }>();
  const [problem, setProblem] = useState<string>();
  const [searching, setSearching] = useState(false);
  const [authorizing, setAuthorizing] = useState(false);
  const attempted = useRef(new Set<string>());
  const t = useTheme();
  const recipients = guestEmails(guests);
  const optionalSet = new Set((optional ?? []).map(email => email.toLowerCase()));
  const candidates = guestEmails(query);
  const canAdd = candidates.length > 0 && candidates.every(isGuestEmail);
  const canSearch = !!account && googlePeopleAvailable && permission?.account === account && permission.enabled;
  const local = useMemo(() => mergeSuggestions([...(savedContacts ?? []), ...localContacts]), [savedContacts, localContacts]);

  useEffect(() => {
    attempted.current.clear();
    if (!account || !googlePeopleAvailable) return;
    let disposed = false;
    void listGoogleAccounts().then(accounts => {
      const connection = accounts.find(item => item.email === account);
      if (!disposed) setPermission({ account, enabled: !!(connection?.contactsEnabled || connection?.directoryEnabled) });
    }).catch(() => { if (!disposed) setProblem('Não foi possível abrir os contatos desta conta.'); });
    return () => { disposed = true; };
  }, [account]);

  useEffect(() => {
    setProblem(undefined); setSearching(false);
    if (!account || !canSearch || query.trim().length < 2 || candidates.length > 1) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setSearching(true);
      void searchGooglePeople(account, query, controller.signal).then(people => {
        if (!controller.signal.aborted) setRemote({ query, account, people });
      }).catch(error => {
        if (!controller.signal.aborted) setProblem(errorMessage(error, 'Busca indisponível.'));
      }).finally(() => {
        if (!controller.signal.aborted) setSearching(false);
      });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [account, canSearch, candidates.length, query]);

  const byEmail = new Map(local.map(contact => [contact.email.toLowerCase(), contact]));
  const unresolved = JSON.stringify(recipients.filter(email => !byEmail.get(email.toLowerCase())?.photo));
  useEffect(() => {
    if (!account || !canSearch) return;
    const pending = (JSON.parse(unresolved) as string[]).filter(email => !attempted.current.has(email));
    if (!pending.length) return;
    const controller = new AbortController();
    void (async () => {
      const found: ContactSuggestion[] = [];
      for (let index = 0; index < pending.length && !controller.signal.aborted; index += 4) {
        const group = pending.slice(index, index + 4);
        const results = await Promise.allSettled(group.map(async email => {
          const people = await searchGooglePeople(account, email, controller.signal);
          return people.find(person => person.email.toLowerCase() === email.toLowerCase());
        }));
        if (controller.signal.aborted) return;
        group.forEach(email => attempted.current.add(email));
        for (const result of results) if (result.status === 'fulfilled' && result.value) found.push(result.value);
      }
      if (found.length && !controller.signal.aborted) onResolve(found);
    })();
    return () => controller.abort();
  }, [account, canSearch, onResolve, unresolved]);

  const authorizeContacts = async () => {
    if (!account || authorizing) return;
    setAuthorizing(true); setProblem(undefined);
    try {
      if (await setGooglePeopleAccess(account, 'contacts', true)) setPermission({ account, enabled: true });
    } catch (error) {
      setProblem(errorMessage(error, 'Não foi possível autorizar seus contatos.'));
    } finally {
      setAuthorizing(false);
    }
  };

  const remoteMatches = remote && remote.account === account && remote.query === query ? remote.people : [];
  const selectedEmails = new Set(recipients.map(email => email.toLowerCase()));
  const suggestions = matchGuestSuggestions(mergeSuggestions([...remoteMatches, ...local]), query)
    .filter(result => !selectedEmails.has(result.email.toLowerCase())).slice(0, pageSize);

  const add = (people: ContactSuggestion[]) => {
    const next = guestEmails([...recipients, ...people.map(person => person.email)].join(',')).join(', ');
    onChange(next, people);
    onQuery('');
  };
  const addTyped = () => add(candidates.map(email => suggestions.find(person => person.email.toLowerCase() === email.toLowerCase())
    ?? byEmail.get(email.toLowerCase()) ?? { email }));

  return <>
    <Txt bold size={15}>Participantes</Txt>
    {recipients.map(email => <View key={email.toLowerCase()} style={[s.row, { minHeight: 42 }]}>
      <GuestIdentity person={byEmail.get(email.toLowerCase()) ?? { email }} />
      {onOptional && <Chip text="Opcional" selected={optionalSet.has(email.toLowerCase())} onPress={() => onOptional(optionalSet.has(email.toLowerCase())
        ? (optional ?? []).filter(item => item.toLowerCase() !== email.toLowerCase()) : [...(optional ?? []), email])} />}
      <IconButton icon="close-outline" label={`Remover ${email}`}
        onPress={() => onChange(recipients.filter(value => value !== email).join(', '), [])} />
    </View>)}
    <Field label="Adicionar participante" placeholder="Nome ou e-mail" autoCapitalize="none"
      autoCorrect={false} value={query} onChangeText={onQuery} onSubmitEditing={() => { if (canAdd) addTyped(); }} />
    {query.trim().length >= 2 && !canSearch && <Txt muted size={12}>{
      !googlePeopleAvailable ? 'Para buscar nos Contatos do Google, use o APK do Life.' :
        !account ? 'Selecione uma agenda Google conectada para buscar nos contatos da conta.' : 'Autorize os contatos para buscar nomes, e-mails e fotos no Google.'
    }</Txt>}
    {!!account && googlePeopleAvailable && permission?.account === account && !permission.enabled && query.trim().length >= 2 &&
      <Button title="Autorizar Contatos do Google" variant="secondary" busy={authorizing} onPress={() => void authorizeContacts()} />}
    {searching && <Txt muted size={12}>Buscando contatos…</Txt>}
    {problem && <Txt muted size={12}>{problem}</Txt>}
    {suggestions.map(person => <Pressable key={person.email.toLowerCase()} accessibilityRole="button"
      accessibilityLabel={`Adicionar ${person.name ? `${person.name}, ` : ''}${person.email}`}
      onPress={() => add([person])} style={[s.row, { minHeight: 48, paddingVertical: 4, borderBottomWidth: 1, borderColor: t.border }]}>
      <GuestIdentity person={person} />
      <Icon name="add-outline" color={t.accent} />
    </Pressable>)}
    {canAdd && <Button title={candidates.length === 1 ? 'Adicionar e-mail' : 'Adicionar e-mails'} variant="secondary"
      onPress={addTyped} />}
    {permissions && onPermissions && recipients.length > 0 && <>
      <Txt bold size={14}>Os convidados podem</Txt>
      <Toggle label="Modificar o evento" value={permissions.modify} onChange={modify => onPermissions({ ...permissions, modify })} />
      <Toggle label="Convidar outras pessoas" value={permissions.invite} onChange={invite => onPermissions({ ...permissions, invite })} />
      <Toggle label="Ver a lista de convidados" value={permissions.seeList} onChange={seeList => onPermissions({ ...permissions, seeList })} />
    </>}
  </>;
}

function GoogleGuestList({ people, organizer, account, savedContacts }: {
  people: GoogleAttendee[]; organizer?: GooglePerson; account?: string; savedContacts?: ContactSuggestion[];
}) {
  const [limit, setLimit] = useState(pageSize);
  const [matches, setMatches] = useState<Record<string, ContactSuggestion>>({});
  const [queried, setQueried] = useState<Set<string>>(() => new Set());
  const organizerIsGuest = !!organizer && people.some(person => person.email && person.email.toLowerCase() === organizer.email?.toLowerCase());
  const rows = organizer && !organizerIsGuest ? [{ ...organizer, organizer: true }, ...people] : people;
  const saved = new Map((savedContacts ?? []).map(contact => [contact.email.toLowerCase(), contact]));
  const emails = JSON.stringify(rows.slice(0, limit).flatMap(person =>
    person.email && !saved.get(person.email.toLowerCase())?.photo ? [person.email.toLowerCase()] : []));
  useEffect(() => { setMatches({}); setQueried(new Set()); }, [account]);
  useEffect(() => {
    if (!account || !googlePeopleAvailable) return;
    const pending = (JSON.parse(emails) as string[]).filter(email => !queried.has(email));
    if (!pending.length) return;
    const controller = new AbortController();
    void (async () => {
      const found: ContactSuggestion[] = [];
      for (let index = 0; index < pending.length && !controller.signal.aborted; index += 4) {
        const group = await Promise.allSettled(pending.slice(index, index + 4).map(async email => {
          const suggestions = await searchGooglePeople(account, email, controller.signal);
          return suggestions.find(person => person.email.toLowerCase() === email);
        }));
        for (const result of group) if (result.status === 'fulfilled' && result.value) found.push(result.value);
      }
      if (controller.signal.aborted) return;
      setMatches(previous => ({ ...previous, ...Object.fromEntries(found.map(person => [person.email.toLowerCase(), person])) }));
      setQueried(previous => new Set([...previous, ...pending]));
    })();
    return () => controller.abort();
  }, [account, emails, queried]);

  if (!rows.length) return null;
  return <>
    <Txt bold size={15}>Participantes</Txt>
    {rows.slice(0, limit).map((guest, index) => {
      const email = guest.email ?? '';
      const contact = matches[email.toLowerCase()] ?? saved.get(email.toLowerCase());
      const note = [
        guest.organizer || organizer?.email && email.toLowerCase() === organizer.email.toLowerCase() ? 'Organizador' : '',
        guest.optional ? 'Opcional' : '',
        attendeeStatus[guest.responseStatus ?? ''],
        guest.comment,
      ].filter(Boolean).join(' · ');
      return <View key={`${email}:${index}`} style={s.row}>
        <GuestIdentity person={{ email, name: guest.displayName || contact?.name || (!email ? 'Participante' : undefined), photo: contact?.photo }} note={note} />
      </View>;
    })}
    {rows.length > limit && <Button title={`Mostrar mais participantes (${rows.length - limit})`} variant="secondary"
      onPress={() => setLimit(current => current + pageSize)} />}
  </>;
}

const webLink = (value?: string) => !!value && /^https:\/\/[^\s]+$/i.test(value);

export function SyncedGoogleDetails({ details, account, meetLink, savedContacts }: {
  details: GoogleEventDetails; account?: string; meetLink: string; savedContacts?: ContactSuggestion[];
}) {
  const [error, setError] = useState<string>();
  const open = (url: string) => {
    setError(undefined);
    void Linking.openURL(url).catch(() => setError('Não foi possível abrir o link.'));
  };
  const attachments = details.attachments?.filter(item => webLink(item.fileUrl)) ?? [];
  const video = details.conference?.find(point => point.entryPointType === 'video' && webLink(point.uri) && point.uri !== meetLink)?.uri;
  const calls = details.conference?.filter(point => ['phone', 'sip'].includes(point.entryPointType ?? '') && (point.label || point.uri)) ?? [];
  return <>
    <GoogleGuestList key={account} people={details.attendees ?? []} organizer={details.organizer} account={account} savedContacts={savedContacts} />
    {!!details.attendeesOmitted && <Txt muted size={12}>O Google disponibilizou apenas parte da lista de participantes.</Txt>}
    {video && <Button title="Abrir videoconferência" icon="videocam-outline" variant="secondary" onPress={() => open(video)} />}
    {calls.map((point, index) => <Txt key={index} muted size={13}>{point.label || point.uri}</Txt>)}
    {attachments.length > 0 && <Txt bold size={15}>Anexos do Google Agenda</Txt>}
    {attachments.map(({ fileUrl, title }, index) => <Button key={`${fileUrl}:${index}`} title={title || `Abrir anexo ${index + 1}`}
      icon="attach-outline" variant="secondary" onPress={() => open(fileUrl!)} />)}
    {webLink(details.htmlLink) && <Button title="Abrir no Google Agenda" icon="open-outline" variant="secondary" onPress={() => open(details.htmlLink!)} />}
    {details.reminders.length > 0 && <View style={{ gap: 3 }}>
      <Txt bold size={14}>{details.usesDefaultReminders ? 'Lembretes padrão da agenda Google' : 'Lembretes do evento no Google'}</Txt>
      {details.reminders.slice().sort((a, b) => a.minutes! - b.minutes!).map((reminder, index) => <Txt key={index} muted size={13}>
        {reminder.method === 'email' ? 'E-mail' : 'Notificação'} · {reminder.minutes ? `${alarmDuration(reminder.minutes)} antes` : 'No início'}
      </Txt>)}
    </View>}
    <ErrorLabel message={error} />
  </>;
}
