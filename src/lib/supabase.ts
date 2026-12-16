import { createClient } from '@supabase/supabase-js';

// Public values: they ship in the browser anyway, and RLS (docs/schema.sql) protects the data.
// Defaults here so any host builds without extra setup; env vars override.
const url = (import.meta.env.PUBLIC_SUPABASE_URL as string | undefined) || 'https://caujehmacpqcvgujzawa.supabase.co';
const key = (import.meta.env.PUBLIC_SUPABASE_ANON_KEY as string | undefined) || 'sb_publishable_BsQlheK9_8m4a64LSJTLkw_yg0SNA9r';
export const configured = !!(url && key);
export const sb = createClient(url || 'https://not-configured.supabase.co', key || 'none');

export const signIn = (back: string) =>
  sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: `${location.origin}${back}`, queryParams: { prompt: 'select_account' } } });
