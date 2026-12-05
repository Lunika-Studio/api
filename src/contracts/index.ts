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
export const adminRoles = ['owner', 'admin'] as const;
export type AdminRole = (typeof adminRoles)[number];
export interface AdminIdentity { id: string; email: string | null; role: AdminRole }

export const inviteAdminSchema = z.object({ email: z.string().trim().toLowerCase().max(254).pipe(z.email()) }).strict();
export type InviteAdminInput = z.infer<typeof inviteAdminSchema>;
export const adminUserParamsSchema = z.object({ id: z.uuid() });
export interface AdminUser {
  id: string;
  email: string | null;
  role: AdminRole;
  /** invited: belum membuka link undangan dan belum mengatur password. */
  status: 'active' | 'invited';
  createdAt: string;
  lastSignInAt: string | null;
}
export interface AdminUserList { users: AdminUser[] }
export interface InviteAdminResult { user: AdminUser; emailSent: boolean }

const categorySlugSchema = z.string().trim().toLowerCase().max(100).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
const categoryNameSchema = z.string().trim().min(1).max(100);
export const createCategorySchema = z.object({
  name: categoryNameSchema,
  // Slug kosong dianggap tidak diisi; server membuatnya dari nama.
  slug: z.preprocess(value => value === '' ? undefined : value, categorySlugSchema.optional()),
}).strict();
export const updateCategorySchema = z.object({
  name: categoryNameSchema.optional(),
  slug: categorySlugSchema.optional(),
}).strict().refine(value => value.name !== undefined || value.slug !== undefined, { message: 'Minimal satu field harus diisi.' });
export const categoryParamsSchema = z.object({ id: z.uuid() });
export type CreateCategoryInput = z.infer<typeof createCategorySchema>;
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;
export interface AdminCategory { id: string; name: string; slug: string; productCount: number; createdAt: string }
export interface AdminCategoryList { categories: AdminCategory[] }
