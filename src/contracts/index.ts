import { z } from 'zod';

export const orderStatuses = ['pending_shipping', 'awaiting_payment', 'payment_verification', 'paid', 'in_production', 'ready_to_ship', 'shipped', 'completed', 'cancelled'] as const;
export type OrderStatus = (typeof orderStatuses)[number];

export const catalogQuerySchema = z.object({
  search: z.string().trim().max(100).default(''),
  category: z.uuid().optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

export const checkoutSchema = z.object({
  customerName: z.string().trim().min(2).max(100),
  whatsapp: z.string().trim().regex(/^\+?[0-9]{9,15}$/),
  shippingAddress: z.string().trim().min(15).max(1000),
  notes: z.string().trim().max(1000).default(''),
  items: z.array(z.object({ variantId: z.uuid(), quantity: z.number().int().min(1).max(99) })).min(1).max(50),
}).strict();

export type CheckoutInput = z.infer<typeof checkoutSchema>;
export interface Category { id: string; name: string; slug: string }
export interface CatalogProduct {
  id: string;
  name: string;
  slug: string;
  description: string;
  material: string;
  productionDays: number;
  priceFrom: number;
  imageUrl: string | null;
  availability: 'in_stock' | 'made_to_order' | 'sold_out';
}
export interface CatalogResponse {
  products: CatalogProduct[];
  categories: Category[];
  page: number;
  hasMore: boolean;
}
export interface ApiError { error: { code: string; message: string }; requestId: string }
export interface AdminIdentity { id: string; email: string | null }
