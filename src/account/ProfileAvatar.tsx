import { useState } from 'react';
import { Image, Pressable } from 'react-native';
import { Icon, IconButton, s, useTheme } from '../ui';
import type { ProfilePhoto } from './profilePhoto';

export function Avatar({ photo, size }: { photo?: ProfilePhoto | null; size: number }) {
  const t = useTheme();
  const [failedUri, setFailedUri] = useState<string>();
  return photo && photo.uri !== failedUri ? (
    <Image accessible={false} source={{ uri: photo.uri }} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: t.tint }}
      onError={() => setFailedUri(photo.uri)} />
  ) : <Icon name="person-circle-outline" size={size} />;
}

export function ProfilePhotoButton({ photo, open }: { photo?: ProfilePhoto | null; open: () => void }) {
  if (!photo) return <IconButton icon="person-circle-outline" label="Meu perfil" onPress={open} />;
  return <Pressable style={s.iconButton} accessibilityRole="button" accessibilityLabel="Meu perfil" hitSlop={4} onPress={open}>
    <Avatar size={32} photo={photo} />
  </Pressable>;
}
