import { useMemo, useState } from 'react';
import { Linking, Pressable, View } from 'react-native';
import { textLinks } from '../../core/shared/text';
import { Button, ErrorLabel, Icon, Txt, s, useTheme } from '../ui';

const firstLinks = 5;

/** The links written in the description, to open: inside its field they can only be edited. */
export function DescriptionLinks({ description, except }: { description: string; except: string }) {
  const t = useTheme();
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string>();
  const links = useMemo(() => textLinks(description).filter(link => link !== except), [description, except]);
  const open = (link: string) => {
    setError(undefined);
    void Linking.openURL(link).catch(() => setError('Não foi possível abrir o link.'));
  };
  if (!links.length) return null;
  return <View>
    {links.slice(0, all ? undefined : firstLinks).map(link => <Pressable key={link} accessibilityRole="link" accessibilityLabel={`Abrir ${link}`}
      onPress={() => open(link)} android_ripple={{ color: t.tint }} style={[s.row, { minHeight: 44 }]}>
      <Icon name="link-outline" color={t.accent} size={18} />
      <View style={{ flex: 1 }}><Txt size={13} color={t.accent} lines={1}>{link.replace(/^https?:\/\/(?:www\.)?/i, '')}</Txt></View>
    </Pressable>)}
    {!all && links.length > firstLinks && <Button title={`Mostrar mais links (${links.length - firstLinks})`} variant="secondary" onPress={() => setAll(true)} />}
    <ErrorLabel message={error} />
  </View>;
}
