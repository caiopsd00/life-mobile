import { Component, type ReactNode } from 'react';
import { View } from 'react-native';
import { Button, ErrorLabel, s } from '../ui';

/** A screen that fails to draw shows this instead of closing the app, whose menu and tabs keep working. React only catches the error in a class. */
export class ScreenBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  retry = () => this.setState({ failed: false });
  render() {
    return this.state.failed ? <View style={s.body}><ErrorLabel message="Algo falhou nesta tela." /><Button title="Tentar de novo" onPress={this.retry} /></View> : this.props.children;
  }
}
