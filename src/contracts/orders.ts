import { z } from 'zod';

const filamentId = z.uuid();
const hexColor = z.string().regex(/^#[0-9a-f]{6}$/);
/** Panjang maksimal data URL snapshot desain (sekitar 150 KB gambar). */
export const MAX_PREVIEW_DATA_URL = 210_000;
export const orderCustomizationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('clicker'), text: z.string().trim().min(1).max(10).regex(/^[A-Z0-9]+$/), keyFilamentId: filamentId, housingFilamentId: filamentId, letterFilamentId: filamentId }).strict(),
  z.object({ kind: z.literal('name'), text: z.string().trim().min(1).max(12).regex(/^[A-Za-z0-9]+(?: [A-Za-z0-9]+)*$/), fontKey: z.enum(['fredoka', 'pacifico', 'lobster', 'anton', 'bangers']), bodyFilamentId: filamentId, fontFilamentId: filamentId }).strict(),
  // Character Keychain: karakter menentukan warna rumah, keycap, dan huruf (bukan filament), jadi warnanya ikut dikirim untuk catatan produksi.
  z.object({ kind: z.literal('character'), text: z.string().trim().min(1).max(7).regex(/^[A-Z0-9]+$/), characterKey: z.string().regex(/^[a-z0-9-]{1,24}$/), characterLabel: z.string().trim().min(1).max(40).regex(/^[\p{L}\p{M}0-9 -]+$/u), colors: z.object({ house: hexColor, keycap: hexColor, letter: hexColor }).strict() }).strict(),
]);
export type OrderCustomization = z.infer<typeof orderCustomizationSchema>;
const destinationSchema = z.object({ id: z.number().int().positive(), label: z.string().trim().min(1).max(300), province: z.string().max(100), city: z.string().max(100), district: z.string().max(100), subdistrict: z.string().max(100), zipCode: z.string().max(10) }).strict();
export const createOrderSchema = z.object({
  address: z.object({ name: z.string().trim().min(2).max(100).regex(/^[\p{L}\p{M}0-9 .,'’-]+$/u), whatsapp: z.string().trim().regex(/^\+?[0-9]{9,15}$/), email: z.string().trim().toLowerCase().max(254).pipe(z.email()), street: z.string().trim().min(8).max(300), destination: destinationSchema,
    location: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).strict().optional(),
  }).strict(),
  items: z.array(z.object({ slug: z.string().max(100).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/), quantity: z.number().int().min(1).max(99), variantId: z.uuid().optional(), customization: orderCustomizationSchema.nullable().default(null), previewImage: z.string().max(MAX_PREVIEW_DATA_URL).regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/).optional() }).strict()).min(1).max(50),
  shipping: z.object({ courierCode: z.string().min(2).max(20), service: z.string().min(1).max(100) }).strict(),
  expectedTotal: z.number().int().positive().safe(),
}).strict();
export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export const customerOrderStatuses = ['awaiting_payment', 'payment_verification', 'in_production', 'shipped', 'completed', 'expired', 'cancelled'] as const;
export type CustomerOrderStatus = (typeof customerOrderStatuses)[number];
export const orderNumberSchema = z.object({ number: z.string().regex(/^LN\d{11,}$/) });
export const adminOrderTransitionSchema = z.object({ status: z.enum(['in_production', 'shipped', 'completed', 'cancelled']), trackingNumber: z.string().trim().max(100).optional(), note: z.string().trim().max(500).default('') }).strict();
export const paymentProofTypes = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const;
export const MAX_PAYMENT_PROOF_BYTES = 3145728;
export const paymentProofUploadSchema = z.object({ contentType: z.enum(['image/jpeg', 'image/png', 'image/webp']) }).strict();
export const paymentSubmissionSchema = z.object({ path: z.string().min(1).max(200) }).strict();
export interface OrderOption { label: string; value: string; color?: string }
export interface OrderItem { id: string; productSlug: string; name: string; summary: string; options: OrderOption[]; customization: OrderCustomization | null; unitPrice: number; quantity: number; image: string | null }
export interface OrderDetail {
  number: string; status: CustomerOrderStatus; createdAt: string; expiresAt: string; serverTime: string;
  customerName: string; whatsapp: string; email: string | null; shippingAddress: string; destination: CreateOrderInput['address']['destination']; location: CreateOrderInput['address']['location'] | null;
  courier: string; service: string; trackingNumber: string | null; subtotal: number; shippingCost: number; uniqueCode: number; total: number;
  qrisImagePath: string; hasPaymentProof: boolean; paymentSubmittedAt: string | null; paidAt: string | null;
  items: OrderItem[]; history: { status: CustomerOrderStatus; createdAt: string; note: string }[];
}
