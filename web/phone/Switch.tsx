import type { SyntheticEvent } from 'react';
import type { SwitchProps } from 'react-native';
import { Switch as WebSwitch } from 'react-native-web';

const keep = (event: SyntheticEvent) => event.stopPropagation();
/** On the phone a touch on a switch is only of the switch; in a browser it would also press the card it is on. */
export const Switch = (props: SwitchProps) => <div onClick={keep} onKeyDown={keep} onKeyUp={keep} style={{ display: 'flex' }}><WebSwitch {...props} /></div>;
