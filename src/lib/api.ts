let inMemoryToken: string | null = null;

export function setAuthToken(token: string | null) {
  inMemoryToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }

  const resp = await fetch(path, {
    ...options,
    headers,
  });

  if (!resp.ok) {
    const errBody = await resp.json().catch(() => ({}));
    throw new Error(
      (errBody as { error?: string }).error || `Permintaan gagal (${resp.status})`
    );
  }

  return resp.json() as Promise<T>;
}

export async function downloadExportFile(format: 'csv' | 'xlsx', minScore?: number) {
  const query = new URLSearchParams({ format });
  if (typeof minScore === 'number' && minScore >= 0) {
    query.set('minScore', String(minScore));
  }
  const headers = new Headers();
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }
  const resp = await fetch(`/api/leads/export?${query.toString()}`, { headers });
  if (!resp.ok) {
    throw new Error(`Gagal mengekspor ${format.toUpperCase()}`);
  }
  const blob = await resp.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `lead-hunter-prospek.${format}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
