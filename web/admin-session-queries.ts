import { QueryClient } from '@tanstack/query-core';

type SessionScope = 'active' | 'history';
type SessionPage = { displays: unknown[]; nextCursor: string | null; modern: boolean };
const sessionKey = (scope?: SessionScope) => scope ? ['admin', 'sessions', scope] : ['admin', 'sessions'];

export function createSessionQueries(load: (path: string, signal: AbortSignal) => Promise<unknown>) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0, networkMode: 'always' } },
  });
  return {
    cancel(scope?: SessionScope): void {
      void client.cancelQueries({ queryKey: sessionKey(scope) });
    },
    clear(): void { client.clear(); },
    read(path: string, scope: SessionScope): Promise<SessionPage> {
      return client.fetchQuery({
        queryKey: [...sessionKey(scope), path],
        queryFn: async ({ signal }) => {
          const value = await load(path, signal);
          if (!value || typeof value !== 'object' || !('displays' in value) ||
              !Array.isArray(value.displays) || value.displays.length > 100) throw new Error('invalid_response');
          const next = 'nextCursor' in value ? value.nextCursor : null;
          if (next !== null && (typeof next !== 'string' || next.length > 100)) throw new Error('invalid_response');
          if ('scope' in value && value.scope !== scope) throw new Error('invalid_response');
          return { displays: value.displays, nextCursor: next, modern: 'scope' in value };
        },
      });
    },
  };
}
