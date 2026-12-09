import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { passwordInvocation, passwordOrigin, passwordPage, type DerivePassword } from './passwordCrypto';

const failure = 'Não foi possível verificar a senha neste aparelho. Tente novamente.';
const timeout = 'A verificação da senha demorou demais. Tente novamente.';
const isLocalPage = (url: string) => url === passwordOrigin || url === passwordPage.baseUrl;

type Request = {
  id: number;
  script: string;
  resolve: (verifier: string) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export function PasswordWorker({ ref }: { ref: Ref<DerivePassword> }) {
  const webView = useRef<WebView<object>>(null);
  const counter = useRef(0);
  const request = useRef<Request | undefined>(undefined);
  const [active, setActive] = useState<number>();

  const finish = (id: number, result: string | Error) => {
    const current = request.current;
    if (!current || current.id !== id) return;
    clearTimeout(current.timer);
    request.current = undefined;
    setActive(undefined);
    if (result instanceof Error) current.reject(result);
    else current.resolve(result);
  };

  useImperativeHandle(ref, () => (password, salt, rounds) => {
    if (request.current) return Promise.reject(new Error('Já existe uma verificação em andamento.'));
    const id = ++counter.current;
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => finish(id, new Error(timeout)), 15_000);
      request.current = { id, script: passwordInvocation(password, salt, rounds), timer, resolve, reject };
      setActive(id);
    });
  });

  useEffect(() => () => {
    const current = request.current;
    if (current) {
      clearTimeout(current.timer);
      request.current = undefined;
      current.reject(new Error(failure));
    }
  }, []);

  if (active === undefined) return null;
  const fail = () => finish(active, new Error(failure));
  const message = ({ nativeEvent }: WebViewMessageEvent) => {
    const current = request.current;
    if (!current || current.id !== active) return;
    if (!isLocalPage(nativeEvent.url)) { fail(); return; }
    try {
      const data = JSON.parse(nativeEvent.data);
      if (data?.type === 'ready') {
        const view = webView.current;
        if (!view) { fail(); return; }
        if (current.script) {
          view.injectJavaScript(current.script);
          current.script = '';
        }
      } else if (data?.type === 'derived' && !current.script && typeof data.verifier === 'string' && /^[0-9a-f]{64}$/.test(data.verifier)) {
        finish(active, data.verifier);
      } else { fail(); }
    } catch { fail(); }
  };

  return <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', opacity: 0, width: 1, height: 1 }}>
    <WebView<object> key={active} ref={webView} source={passwordPage} originWhitelist={['*']}
      onShouldStartLoadWithRequest={({ url }) => isLocalPage(url)}
      onMessage={message} onError={fail} onHttpError={fail} onRenderProcessGone={fail}
      cacheEnabled={false} domStorageEnabled={false} thirdPartyCookiesEnabled={false}
      allowFileAccess={false} mixedContentMode="never" webviewDebuggingEnabled={false}
      javaScriptCanOpenWindowsAutomatically={false} setSupportMultipleWindows={false} />
  </View>;
}
