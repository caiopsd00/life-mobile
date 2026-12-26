// Install before any date math, including the headless alarm renewal task.
import './core/shared/zoneOffsets';
import { registerRootComponent } from 'expo';
import { AppRegistry } from 'react-native';
import App from './src/App';
import { renewAlerts } from './core/alarms/alarms';

AppRegistry.registerHeadlessTask('life.renewAlerts', () => renewAlerts);
registerRootComponent(App);
