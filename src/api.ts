const KEY = "flash.key";

export class AuthError extends Error {}

export function getKey(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function setKey(key: string | null) {
  try {
    if (key) localStorage.setItem(KEY, key.trim());
    else localStorage.removeItem(KEY);
  } catch {
    // private mode: the key lives only as long as the page
  }
}

export async function api<T>(path: string, opts: { json?: unknown; method?: string } = {}): Promise<T> {
  const hasBody = opts.json !== undefined;
  const res = await fetch(`/api/v1${path}`, {
    method: opts.method ?? (hasBody ? "POST" : "GET"),
    headers: { authorization: `Bearer ${getKey() ?? ""}`, ...(hasBody ? { "content-type": "application/json" } : {}) },
    body: hasBody ? JSON.stringify(opts.json) : undefined,
  });
  if (res.status === 401) throw new AuthError("That access key was not accepted.");
  if (!res.ok) throw new Error(`Server error ${res.status}`);
  return res.json() as Promise<T>;
}
