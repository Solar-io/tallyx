export interface ApiConfig {
  baseUrl: string;
  token: string;
  /** When true, send token as x-api-key header instead of Bearer token */
  useApiKey?: boolean;
}

/**
 * The only thing the tools know about where the tasks are: REST-shaped requests. `httpApi` sends
 * them to a Tallyx server; the desktop app answers the same requests from its local store
 * (src/lib/mcp/localApi.ts). Tool modules import this TYPE only, so the app can bundle them.
 */
export interface Api {
  get<T>(endpoint: string): Promise<T>;
  post<T>(endpoint: string, data: unknown): Promise<T>;
  patch<T>(endpoint: string, data: unknown): Promise<T>;
  del<T>(endpoint: string): Promise<T>;
}

export async function apiRequest<T>(
  config: ApiConfig,
  endpoint: string,
  options: RequestInit = {}
): Promise<T> {
  const url = `${config.baseUrl}${endpoint}`;

  const authHeader: Record<string, string> = config.useApiKey
    ? { 'x-api-key': config.token }
    : { 'Authorization': `Bearer ${config.token}` };

  const response = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      // Identify this client to the server. Task completions from the MCP
      // server used to be logged as `via=unknown`, identical to the web UI,
      // the reminder toast and iOS sync — so a recurrence failure could not be
      // pinned to a surface. Sent on every request, since any of them may end
      // up flipping is_completed.
      'X-Tallyx-Via': 'mcp',
      ...authHeader,
      ...options.headers,
    },
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: response.statusText })) as { error?: string };
    throw new Error(error.error || `API error: ${response.status}`);
  }

  return response.json() as Promise<T>;
}

export function httpApi(config: ApiConfig): Api {
  const send = <T>(method: string, endpoint: string, data?: unknown) =>
    apiRequest<T>(config, endpoint, { method, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
  return {
    get: (endpoint) => send('GET', endpoint),
    post: (endpoint, data) => send('POST', endpoint, data),
    patch: (endpoint, data) => send('PATCH', endpoint, data),
    del: (endpoint) => send('DELETE', endpoint),
  };
}
