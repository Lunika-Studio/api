import type { SupabaseClient } from '@supabase/supabase-js';

export const PRODUCT_BUCKET = 'products';

/** Supabase Storage calls the API needs, kept behind an interface so tests never reach the network. */
export interface StorageGateway {
  /** Token sekali pakai agar browser admin bisa mengunggah satu file ke path itu langsung ke Storage. */
  createUploadToken(path: string): Promise<string>;
  exists(path: string): Promise<boolean>;
  remove(paths: string[]): Promise<void>;
}

export class StorageGatewayError extends Error {
  constructor() { super('Storage gateway failed'); }
}

export function supabaseStorageGateway(client: SupabaseClient): StorageGateway {
  const bucket = () => client.storage.from(PRODUCT_BUCKET);
  return {
    async createUploadToken(path) {
      const { data, error } = await bucket().createSignedUploadUrl(path);
      if (error || !data) throw new StorageGatewayError();
      return data.token;
    },
    async exists(path) {
      const { data, error } = await bucket().exists(path);
      if (error) throw new StorageGatewayError();
      return data;
    },
    async remove(paths) {
      if (paths.length === 0) return;
      const { error } = await bucket().remove(paths);
      if (error) throw new StorageGatewayError();
    },
  };
}
