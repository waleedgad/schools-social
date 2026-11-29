import "server-only";
import { pickProviders } from "./integrations";
import { supabaseAnonKey, supabaseUrl } from "./supabase/config";

// Release 0.17: the Google and Microsoft sign-in buttons show by themselves
// once the provider is switched on in Supabase (Authentication > Sign In /
// Providers), so no extra Vercel setting is needed. Supabase's public
// /auth/v1/settings says which providers are on; asked at most every 5 minutes.
export async function supabaseProviders(): Promise<Record<string, boolean>> {
  if (!supabaseUrl || !supabaseAnonKey) return {};
  try {
    const res = await fetch(`${supabaseUrl}/auth/v1/settings`, { headers: { apikey: supabaseAnonKey }, next: { revalidate: 300 }, signal: AbortSignal.timeout(4000) });
    if (!res.ok) return {};
    return ((await res.json()) as { external?: Record<string, boolean> }).external ?? {};
  } catch {
    return {};
  }
}

export async function signInProviders() {
  return pickProviders(await supabaseProviders(), { google: process.env.AUTH_GOOGLE, microsoft: process.env.AUTH_MICROSOFT });
}

// Release 0.19 (L-31): the database's own timer password (update 0026).
// Asking with an empty password answers false when it is there, and an
// error when the update hasn't been run yet.
export async function databaseSwitches(): Promise<Record<string, boolean>> {
  const { createAdminClient, isAdminConfigured } = await import("./supabase/admin");
  if (!isAdminConfigured) return {};
  const { error } = await createAdminClient().rpc("cron_token_ok", { p_token: "" });
  return { cron: !error };
}
