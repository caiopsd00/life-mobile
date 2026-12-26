/** Requests to Google: the time limit, the authorization and what each refusal means. */

const limitReasons = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded', 'dailyLimitExceeded']);

export class GoogleCalendarHttpError extends Error {
  /** The Google answers some usage limits with 403; those are a pause, not a missing permission. */
  readonly limited: boolean;
  readonly status: number;
  constructor(status: number, reason?: string) {
    const limited = status === 429 || status === 403 && !!reason && limitReasons.has(reason);
    super(status === 401 ? 'Autorize novamente esta conta do Google no Life.' :
      limited ? 'O Google limitou as consultas temporariamente. Tente mais tarde.' :
        status === 403 ? 'O Google recusou a leitura da agenda. Confira as permissões e a configuração da API.' :
          status === 404 || status === 410 ? 'Isto não existe mais nesta agenda do Google. Sincronize para atualizar.' :
            'O Google Agenda não respondeu à atualização. Tente novamente.');
    this.limited = limited;
    this.status = status;
  }
}

/**
 * Whether Google refused a request with one of these statuses. A usage limit, which can also come as 403, is a pause
 * and not a refusal.
 */
export const googleRefused = (error: unknown, ...statuses: number[]) =>
  error instanceof GoogleCalendarHttpError && !error.limited && statuses.includes(error.status);

/** Whether a failure is not about the request itself, so the next ones would fail too: no internet, no authorization or a usage limit. */
export const googleUnavailable = (error: unknown) => !(error instanceof GoogleCalendarHttpError) || error.limited || error.status === 401;

/** What kept a request from leaving here, in words for the user. It counts as Google out of reach. */
export class NotSent extends Error {}

let forgetToken: (token: string) => Promise<unknown> = async () => undefined;
/** Where the tokens come from says how to drop one that Google no longer takes: until then, Android would give the same one again. */
export const whenTokenRefused = (forget: typeof forgetToken) => { forgetToken = forget; };

export type GoogleCall = { method?: string; headers?: Record<string, string>; body?: string; redirect?: RequestRedirect; timeout?: number; signal?: AbortSignal };

/** Calls Google and reads the answer, both within the time limit; `signal` gives up earlier. */
export async function callGoogle<T>(token: string, url: string, read: (response: Response) => Promise<T>,
  { method = 'GET', timeout = 25_000, signal, headers, ...init }: GoogleCall = {}): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, timeout);
  signal?.addEventListener('abort', abort);
  if (signal?.aborted) abort();
  try {
    const response = await fetch(url, {
      ...init, method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...headers }, signal: controller.signal,
    });
    if (response.status === 401) await forgetToken(token).catch(() => undefined);
    return await read(response);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
