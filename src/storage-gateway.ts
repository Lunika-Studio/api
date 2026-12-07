import type { SupabaseClient } from '@supabase/supabase-js';

export const PRODUCT_BUCKET = 'products';
export const PAYMENT_PROOF_BUCKET = 'payment-proofs';
export const ORDER_PREVIEW_BUCKET = 'order-previews';
export const SHARE_PREVIEW_BUCKET = 'share-previews';
export type StorageBucket = typeof PRODUCT_BUCKET | typeof PAYMENT_PROOF_BUCKET | typeof ORDER_PREVIEW_BUCKET | typeof SHARE_PREVIEW_BUCKET;

/** Supabase Storage calls the API needs, kept behind an interface so tests never reach the network. */
export interface StorageGateway {
  /** Token sekali pakai agar browser admin bisa mengunggah satu file ke path itu langsung ke Storage. */
  createUploadToken(path: string, bucket?: StorageBucket): Promise<string>;
  exists(path: string, bucket?: StorageBucket): Promise<boolean>;
  remove(paths: string[], bucket?: StorageBucket): Promise<void>;
  /** Mengunggah berkas dari server (dipakai untuk snapshot desain pesanan). */
  upload(path: string, body: Buffer, contentType: string, bucket?: StorageBucket): Promise<void>;
  /** Ukuran file terunggah (byte), atau null bila belum ada. */
  size(path: string, bucket?: StorageBucket): Promise<number | null>;
  /** URL baca singkat untuk bucket privat. */
  createReadUrl(path: string, bucket?: StorageBucket, expiresInSeconds?: number): Promise<string>;
}

export class StorageGatewayError extends Error {
  constructor() { super('Storage gateway failed'); }
}

export function supabaseStorageGateway(client: SupabaseClient): StorageGateway {
  const bucketOf = (name: StorageBucket) => client.storage.from(name);
  return {
    async createUploadToken(path, bucket = PRODUCT_BUCKET) {
      const { data, error } = await bucketOf(bucket).createSignedUploadUrl(path);
      if (error || !data) throw new StorageGatewayError();
      return data.token;
    },
    async exists(path, bucket = PRODUCT_BUCKET) {
      const { data, error } = await bucketOf(bucket).exists(path);
      if (error) throw new StorageGatewayError();
      return data;
    },
    async remove(paths, bucket = PRODUCT_BUCKET) {
      if (paths.length === 0) return;
      const { error } = await bucketOf(bucket).remove(paths);
      if (error) throw new StorageGatewayError();
    },
    async upload(path, body, contentType, bucket = PRODUCT_BUCKET) {
      const { error } = await bucketOf(bucket).upload(path, body, { contentType, upsert: false });
      if (error) throw new StorageGatewayError();
    },
    async size(path, bucket = PRODUCT_BUCKET) {
      const { data, error } = await bucketOf(bucket).info(path);
      if (error || !data) return null;
      return typeof data.size === 'number' ? data.size : null;
    },
    async createReadUrl(path, bucket = PRODUCT_BUCKET, expiresInSeconds = 60) {
      const { data, error } = await bucketOf(bucket).createSignedUrl(path, expiresInSeconds);
      if (error || !data) throw new StorageGatewayError();
      return data.signedUrl;
    },
  };
}
