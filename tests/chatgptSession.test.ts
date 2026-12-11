import { beforeEach, expect, it, vi } from 'vitest';
import { connectChatGpt } from '../src/chatgpt/session';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  openURL: vi.fn(),
  prepareLogin: vi.fn(),
  waitForLogin: vi.fn(),
  cancelLogin: vi.fn(),
  verifyIdToken: vi.fn(),
  nativeNetworkAvailable: false,
  nativeRequest: vi.fn(),
  appState: { currentState: 'active' as 'active' | 'background', addEventListener: vi.fn() },
  removeAppStateListener: vi.fn(),
  setItem: vi.fn(),
}));

vi.mock('expo/fetch', () => ({ fetch: mocks.fetch }));
vi.mock('expo', () => ({
  requireOptionalNativeModule: () => ({
    prepareLogin: mocks.prepareLogin,
    waitForLogin: mocks.waitForLogin,
    cancelLogin: mocks.cancelLogin,
    verifyIdToken: mocks.verifyIdToken,
    get requestOAuth() {
      return mocks.nativeNetworkAvailable ? mocks.nativeRequest : undefined;
    },
  }),
}));
vi.mock('react-native', () => ({
  AppState: mocks.appState,
  Linking: { openURL: mocks.openURL },
}));
vi.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA256' },
  CryptoEncoding: { BASE64: 'base64' },
  digestStringAsync: async () => 'challenge',
  getRandomBytesAsync: async (length: number) => new Uint8Array(length).fill(42),
  randomUUID: () => 'host-fixture',
}));
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
  getItemAsync: async () => null,
  setItemAsync: mocks.setItem,
}));

const issuer = 'https://auth.openai.com';
const dnsFailure = () => new Error('fetch failed: java.net.UnknownHostException');
const tokens = {
  token_type: 'bearer', access_token: 'access', refresh_token: 'refresh', id_token: 'identity',
  expires_in: 3600, scope: 'resource.invoke chatgpt.tokens.use.direct',
};
const metadata = () => Response.json({
  issuer, jwks_uri: `${issuer}/.well-known/jwks.json`, revocation_endpoint: `${issuer}/oauth/revoke`,
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.nativeNetworkAvailable = false;
  mocks.appState.currentState = 'active';
  mocks.appState.addEventListener.mockReturnValue({ remove: mocks.removeAppStateListener });
  mocks.prepareLogin.mockResolvedValue('http://127.0.0.1:1234/auth/callback');
  mocks.waitForLogin.mockResolvedValue({ state: '2a'.repeat(32), code: 'fixture-code', client_id: 'oaiapp_fixture' });
  mocks.cancelLogin.mockResolvedValue(undefined);
  mocks.verifyIdToken.mockResolvedValue({ subject: 'fixture', email: 'fixture@example.com' });
});

it('informa uma falha persistente de DNS antes de abrir o navegador', async () => {
  mocks.fetch.mockRejectedValue(dnsFailure());
  await expect(connectChatGpt('fixture')).rejects.toThrow(/servidor de login do ChatGPT nesta rede ao preparar a autorização/);
  expect(mocks.fetch).toHaveBeenCalledTimes(3);
  expect(mocks.fetch.mock.calls[0][0]).toBe(`${issuer}/.well-known/openid-configuration`);
  expect(mocks.prepareLogin).not.toHaveBeenCalled();
  expect(mocks.openURL).not.toHaveBeenCalled();
});

it('retoma a confirmação da autorização após uma falha transitória de DNS', async () => {
  mocks.fetch.mockResolvedValueOnce(metadata()).mockRejectedValueOnce(dnsFailure())
    .mockResolvedValueOnce(Response.json(tokens)).mockResolvedValueOnce(Response.json({ keys: [] }));
  await expect(connectChatGpt('fixture')).resolves.toBeUndefined();
  expect(mocks.openURL).toHaveBeenCalledOnce();
  expect(mocks.fetch.mock.calls.slice(1, 3).map(([url]) => url)).toEqual([
    `${issuer}/api/accounts/oauth/token`, `${issuer}/api/accounts/oauth/token`,
  ]);
  expect(mocks.verifyIdToken).toHaveBeenCalledOnce();
});

it('mostra a falha na confirmação e evita repetir uma troca de código de resultado incerto', async () => {
  mocks.fetch.mockResolvedValueOnce(metadata()).mockRejectedValueOnce(new Error('connection reset'));
  await expect(connectChatGpt('fixture')).rejects.toThrow(/para confirmar a autorização/);
  expect(mocks.fetch).toHaveBeenCalledTimes(2);
  expect(mocks.nativeRequest).not.toHaveBeenCalled();
});

const nativeResponse = (payload: object, status = 200) => ({ status, body: JSON.stringify(payload) });
const nativeMetadata = () => nativeResponse({
  issuer, jwks_uri: `${issuer}/.well-known/jwks.json`, revocation_endpoint: `${issuer}/oauth/revoke`,
});

it('usa o transporte nativo para a troca do código e valida a identidade recebida', async () => {
  mocks.nativeNetworkAvailable = true;
  mocks.nativeRequest.mockResolvedValueOnce(nativeMetadata())
    .mockResolvedValueOnce(nativeResponse(tokens))
    .mockResolvedValueOnce(nativeResponse({ keys: [] }));

  await expect(connectChatGpt('fixture')).resolves.toBeUndefined();
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.nativeRequest.mock.calls.map(([path]) => path)).toEqual([
    '/.well-known/openid-configuration', '/api/accounts/oauth/token', '/.well-known/jwks.json',
  ]);
  const fields = new URLSearchParams(mocks.nativeRequest.mock.calls[1][1]);
  expect(fields.get('code')).toBe('fixture-code');
  expect(fields.get('code_verifier')).toBe('2a'.repeat(32));
  expect(fields.get('redirect_uri')).toBe('http://127.0.0.1:1234/auth/callback');
  expect(fields.has('client_secret')).toBe(false);
  expect(mocks.verifyIdToken).toHaveBeenCalledOnce();
});

it('distingue falha de DNS na etapa anterior à abertura do navegador', async () => {
  mocks.nativeNetworkAvailable = true;
  mocks.nativeRequest.mockRejectedValueOnce(Object.assign(new Error('mensagem privada'), { code: 'CHATGPT_OAUTH_DNS' }));

  await expect(connectChatGpt('fixture')).rejects.toThrow(/auth.openai.com ao preparar a autorização \(DNS\)/);
  expect(mocks.openURL).not.toHaveBeenCalled();
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it('mostra falha TLS na confirmação sem repetir o POST nem exibir a exceção bruta', async () => {
  mocks.nativeNetworkAvailable = true;
  mocks.nativeRequest.mockResolvedValueOnce(nativeMetadata())
    .mockRejectedValueOnce(Object.assign(new Error('mensagem privada'), { code: 'CHATGPT_OAUTH_TLS' }));

  await expect(connectChatGpt('fixture')).rejects.toThrow(/conexão segura com o ChatGPT ao confirmar a autorização \(TLS\)\.$/);
  expect(mocks.nativeRequest).toHaveBeenCalledTimes(2);
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it('distingue uma rejeição HTTP de uma falha de conexão', async () => {
  mocks.nativeNetworkAvailable = true;
  mocks.nativeRequest.mockResolvedValueOnce(nativeMetadata())
    .mockResolvedValueOnce(nativeResponse({ error: 'server_error' }, 503));

  await expect(connectChatGpt('fixture')).rejects.toThrow(/HTTP 503/);
  expect(mocks.nativeRequest).toHaveBeenCalledTimes(2);
  expect(mocks.verifyIdToken).not.toHaveBeenCalled();
});

it('troca o código somente quando o Life volta ao primeiro plano', async () => {
  mocks.nativeNetworkAvailable = true;
  mocks.nativeRequest.mockResolvedValueOnce(nativeMetadata())
    .mockResolvedValueOnce(nativeResponse(tokens))
    .mockResolvedValueOnce(nativeResponse({ keys: [] }));
  mocks.openURL.mockImplementationOnce(async () => { mocks.appState.currentState = 'background'; });

  const login = connectChatGpt('fixture');
  await vi.waitFor(() => expect(mocks.appState.addEventListener).toHaveBeenCalledOnce());
  expect(mocks.nativeRequest).toHaveBeenCalledExactlyOnceWith('/.well-known/openid-configuration', null);

  mocks.appState.currentState = 'active';
  mocks.appState.addEventListener.mock.calls[0][1]('active');
  await expect(login).resolves.toBeUndefined();
  expect(mocks.nativeRequest).toHaveBeenCalledTimes(3);
  expect(mocks.removeAppStateListener).toHaveBeenCalledOnce();
});

it('cancela a espera pelo retorno ao Life sem trocar o código', async () => {
  const scope = new AbortController();
  mocks.nativeNetworkAvailable = true;
  mocks.nativeRequest.mockResolvedValueOnce(nativeMetadata());
  mocks.openURL.mockImplementationOnce(async () => { mocks.appState.currentState = 'background'; });

  const outcome = expect(connectChatGpt('fixture', undefined, scope.signal)).rejects.toThrow('Operação cancelada.');
  await vi.waitFor(() => expect(mocks.appState.addEventListener).toHaveBeenCalledOnce());
  scope.abort();

  await outcome;
  expect(mocks.nativeRequest).toHaveBeenCalledOnce();
  expect(mocks.verifyIdToken).not.toHaveBeenCalled();
  expect(mocks.removeAppStateListener).toHaveBeenCalledOnce();
});
