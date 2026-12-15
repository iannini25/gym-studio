// A minimal HTTP client that behaves like the SPA: it keeps the session cookie and
// sends the CSRF token on mutations unless a test asks it not to.
const SESSION_COOKIE = 'gym_session';

export interface ApiResponse<T = any> {
  status: number;
  headers: Headers;
  body: T;
  text: string;
}

export interface RequestOptions {
  /** `false` omits the X-CSRF-Token header; a string sends that value instead of the stored token. */
  csrf?: boolean | string;
}

export class ApiClient {
  sessionCookie: string | null = null;
  csrfToken: string | null = null;

  constructor(readonly baseUrl: string) {}

  get<T = any>(path: string): Promise<ApiResponse<T>> {
    return this.request<T>('GET', path);
  }

  post<T = any>(path: string, body?: unknown, options?: RequestOptions): Promise<ApiResponse<T>> {
    return this.request<T>('POST', path, body, options);
  }

  put<T = any>(path: string, body?: unknown, options?: RequestOptions): Promise<ApiResponse<T>> {
    return this.request<T>('PUT', path, body, options);
  }

  patch<T = any>(path: string, body?: unknown, options?: RequestOptions): Promise<ApiResponse<T>> {
    return this.request<T>('PATCH', path, body, options);
  }

  delete<T = any>(path: string, body?: unknown, options?: RequestOptions): Promise<ApiResponse<T>> {
    return this.request<T>('DELETE', path, body, options);
  }

  async request<T = any>(method: string, path: string, body?: unknown, options: RequestOptions = {}): Promise<ApiResponse<T>> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.sessionCookie) headers.Cookie = `${SESSION_COOKIE}=${this.sessionCookie}`;
    const csrf = options.csrf ?? true;
    if (method !== 'GET' && csrf !== false) {
      const token = typeof csrf === 'string' ? csrf : this.csrfToken;
      if (token) headers['X-CSRF-Token'] = token;
    }

    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });

    for (const cookie of response.headers.getSetCookie()) {
      if (!cookie.startsWith(`${SESSION_COOKIE}=`)) continue;
      const value = cookie.slice(SESSION_COOKIE.length + 1).split(';')[0];
      this.sessionCookie = value || null;
      if (!value) this.csrfToken = null;
    }

    const text = await response.text();
    let parsed: any = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // Leave non-JSON bodies as text.
    }
    const issuedToken = parsed?.data?.csrfToken;
    if (typeof issuedToken === 'string') this.csrfToken = issuedToken;

    return { status: response.status, headers: response.headers, body: parsed as T, text };
  }

  async login(email: string, password: string): Promise<ApiResponse> {
    return this.post('/api/auth/login', { email, password });
  }
}

export async function signIn(baseUrl: string, email: string, password: string): Promise<ApiClient> {
  const client = new ApiClient(baseUrl);
  const response = await client.login(email, password);
  if (response.status !== 200) {
    throw new Error(`Sign-in failed for ${email}: ${response.status} ${response.text}`);
  }
  return client;
}
