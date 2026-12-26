import type { KeyboardEvent, SyntheticEvent } from 'react';
import type { SwitchProps } from 'react-native';
import { Switch as WebSwitch } from 'react-native-web';

const keep = (event: SyntheticEvent) => event.stopPropagation();
/** The other keys, as Esc, are not of the switch. */
const keepPress = (event: KeyboardEvent) => { if (event.key === 'Enter' || event.key === ' ') keep(event); };
/** On the phone a touch on a switch is only of the switch; in a browser it would also press the card it is on. */
export const Switch = (props: SwitchProps) => <div onClick={keep} onKeyDown={keepPress} onKeyUp={keepPress} style={{ display: 'flex' }}><WebSwitch {...props} /></div>;
