export type DerivePassword = (password: string, salt: string, rounds: number) => Promise<string>;

export const passwordOrigin = 'https://life-auth.invalid';

// Static local content provides a secure context for WebCrypto on Android.
// The page never receives an email/account ID or opens a network connection.
export const passwordScript = `
  (() => {
    const send = message => window.ReactNativeWebView.postMessage(JSON.stringify(message));
    if (!window.isSecureContext || !globalThis.crypto?.subtle) {
      send({ type: 'unavailable' });
      return;
    }

    window.deriveLifePassword = async ([password, salt, rounds]) => {
      try {
        if (!/^[0-9a-f]{32}$/i.test(salt) || !Number.isSafeInteger(rounds) || rounds <= 0) {
          throw new Error('Invalid stored password parameters');
        }
        const saltBytes = Uint8Array.from(salt.match(/../g), pair => parseInt(pair, 16));
        const passwordBytes = new TextEncoder().encode(password);
        const key = await crypto.subtle.importKey('raw', passwordBytes, 'PBKDF2', false, ['deriveBits'])
          .finally(() => passwordBytes.fill(0));
        const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: saltBytes, iterations: rounds, hash: 'SHA-256' }, key, 256);
        const bytes = new Uint8Array(bits);
        const verifier = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
        bytes.fill(0);
        send({ type: 'derived', verifier });
      } catch {
        send({ type: 'failure' });
      }
    };
    send({ type: 'ready' });
  })();
`;

export const passwordPage = {
  baseUrl: `${passwordOrigin}/`,
  html: `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><script>${passwordScript}</script>`,
};

export const passwordInvocation = (password: string, salt: string, rounds: number) =>
  `window.deriveLifePassword(${JSON.stringify([password, salt, rounds])}); true;`;
