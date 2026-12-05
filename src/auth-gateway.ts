import type { SupabaseClient } from '@supabase/supabase-js';

export interface AuthUser { id: string; email: string | null }

/** Supabase Auth calls the API needs, kept behind an interface so tests never reach the network. */
export interface AuthGateway {
  verifyToken(token: string): Promise<AuthUser | null>;
  /** Sends Supabase's invite email; the link lands on redirectTo where the new admin sets a password. */
  inviteByEmail(email: string, redirectTo: string): Promise<AuthUser>;
  deleteUser(id: string): Promise<void>;
}

export class AuthGatewayError extends Error {
  constructor(public reason: 'rate_limited' | 'email_exists' | 'failed') { super(`Auth gateway: ${reason}`); }
}

export function supabaseAuthGateway(client: SupabaseClient): AuthGateway {
  return {
    async verifyToken(token) {
      const { data, error } = await client.auth.getUser(token);
      if (error || !data.user) return null;
      return { id: data.user.id, email: data.user.email ?? null };
    },
    async inviteByEmail(email, redirectTo) {
      const { data, error } = await client.auth.admin.inviteUserByEmail(email, { redirectTo });
      if (error || !data.user) {
        if (error?.status === 429 || error?.code === 'over_email_send_rate_limit') throw new AuthGatewayError('rate_limited');
        if (error?.code === 'email_exists' || error?.status === 422) throw new AuthGatewayError('email_exists');
        throw new AuthGatewayError('failed');
      }
      return { id: data.user.id, email: data.user.email ?? email };
    },
    async deleteUser(id) {
      const { error } = await client.auth.admin.deleteUser(id);
      if (error) throw new AuthGatewayError('failed');
    },
  };
}
