import { createClient } from '@supabase/supabase-js';

import { SB_URL as url, SB_KEY as key } from './env';
export const configured = !!(url && key);
export const sb = createClient(url || 'https://not-configured.supabase.co', key || 'none');

export const signIn = (back: string) =>
  sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: `${location.origin}${back}`, queryParams: { prompt: 'select_account' } } });
