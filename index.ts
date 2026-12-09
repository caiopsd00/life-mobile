import { registerRootComponent } from 'expo';
import { AppRegistry } from 'react-native';
import App from './src/App';
import { renewAlerts } from './src/alarms';

AppRegistry.registerHeadlessTask('life.renewAlerts', () => renewAlerts);
registerRootComponent(App);
