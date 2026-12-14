import { env, SELF } from 'cloudflare:test';

export function getTestBootstrapPassword(): string {
  return (
    (env as unknown as { ADMIN_BOOTSTRAP_PASSWORD?: string }).ADMIN_BOOTSTRAP_PASSWORD ??
    'TestAdminPassword!2026'
  );
}

export async function loginAdminSession(
  password: string = getTestBootstrapPassword(),
  extraHeaders: Record<string, string> = {},
): Promise<{ readonly response: Response; readonly cookiePair: string }> {
  const response = await SELF.fetch('http://localhost/api/admin/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
    body: JSON.stringify({ password }),
  });
  const setCookie = response.headers.get('Set-Cookie') ?? '';
  const cookiePair = setCookie.split(';')[0] ?? '';
  return { response, cookiePair };
}

export async function adminHeaders(
  password: string = getTestBootstrapPassword(),
): Promise<HeadersInit> {
  const { response, cookiePair } = await loginAdminSession(password);
  if (response.status !== 200 || !cookiePair) {
    throw new Error(`Admin test login failed with status ${response.status}`);
  }
  return {
    Cookie: cookiePair,
    'Content-Type': 'application/json',
  };
}
