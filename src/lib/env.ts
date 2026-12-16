// Public values: they ship in the browser anyway, and RLS (docs/schema.sql) protects the data.
// Defaults here so any host builds without extra setup; env vars override.
export const SB_URL = (import.meta.env.PUBLIC_SUPABASE_URL as string | undefined) || 'https://caujehmacpqcvgujzawa.supabase.co';
export const SB_KEY = (import.meta.env.PUBLIC_SUPABASE_ANON_KEY as string | undefined) || 'sb_publishable_BsQlheK9_8m4a64LSJTLkw_yg0SNA9r';

/** Public read from Supabase REST without the 200 KB client library (home page only needs these). */
export async function homeData() {
  const h = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` };
  const get = (p: string, init: RequestInit = {}) => fetch(`${SB_URL}/rest/v1/${p}`, { ...init, headers: { ...h, ...(init.headers ?? {}) } })
    .then((r) => (r.ok ? r.json() : null));
  const [set, items, stats] = await Promise.all([
    get('settings?select=*&limit=1').then((r) => r?.[0] ?? null),
    get('items?select=*&order=sort,id'),
    get('rpc/stats', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
  ]);
  return { set, items: items ?? [], stats };
}
