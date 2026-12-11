import { useRef, useState } from 'react';
import { Image, Pressable, View } from 'react-native';
import { chooseGoogleProfilePhoto, googleProfilePhotoAvailable } from './googleCalendar/sync';
import { removeProfilePhoto, saveProfilePhoto, type ProfilePhoto } from './profilePhoto';
import { Button, ErrorLabel, Icon, IconButton, Section, Txt, s, useTheme } from './ui';

function Avatar({ photo, size }: { photo?: ProfilePhoto | null; size: number }) {
  const t = useTheme();
  const [failedUri, setFailedUri] = useState<string>();
  return photo && photo.uri !== failedUri ? (
    <Image source={{ uri: photo.uri }} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: t.tint }}
      onError={() => setFailedUri(photo.uri)} />
  ) : <Icon name="person-circle-outline" size={size} />;
}

export function ProfilePhotoButton({ photo, open }: { photo?: ProfilePhoto | null; open: () => void }) {
  if (!photo) return <IconButton icon="person-circle-outline" label="Meu perfil" onPress={open} />;
  return <Pressable style={s.iconButton} accessibilityRole="button" accessibilityLabel="Meu perfil" hitSlop={4} onPress={open}>
    <Avatar size={32} photo={photo} />
  </Pressable>;
}

export function ProfilePhotoSection({ profile, photo, onChange }: {
  profile: string; photo?: ProfilePhoto | null; onChange: (value: ProfilePhoto | null) => void;
}) {
  const pending = useRef(false);
  const [busy, setBusy] = useState<'save' | 'remove'>();
  const [error, setError] = useState<string>();

  const run = async (action: 'save' | 'remove') => {
    if (pending.current) return;
    pending.current = true;
    setBusy(action); setError(undefined);
    try {
      if (action === 'remove') {
        await removeProfilePhoto(profile);
        onChange(null);
      } else {
        const source = await chooseGoogleProfilePhoto();
        if (source) onChange(await saveProfilePhoto(profile, source));
        else setError('A seleção da conta Google foi cancelada.');
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Não foi possível atualizar a foto.');
    } finally {
      pending.current = false;
      setBusy(undefined);
    }
  };

  return <Section title="Foto de perfil">
    <View style={s.row}>
      <Avatar size={56} photo={photo} />
      <View style={s.screen}>
        <Txt bold>{photo ? 'Foto da conta Google' : 'Foto do Google'}</Txt>
        {!!photo && <Txt muted size={13} lines={1}>{photo.email}</Txt>}
      </View>
    </View>
    {googleProfilePhotoAvailable
      ? <Button title={photo ? 'Atualizar ou trocar foto do Google' : 'Usar foto do Google'} icon="person-circle-outline"
        variant="secondary" busy={busy === 'save'} disabled={!!busy || photo === undefined} onPress={() => void run('save')} />
      : <Txt muted size={13}>Abra o APK do Life para escolher a foto da sua conta Google.</Txt>}
    {!!photo && <Button title="Remover foto" variant="secondary" busy={busy === 'remove'} disabled={!!busy}
      onPress={() => void run('remove')} />}
    <ErrorLabel message={error} />
  </Section>;
}
