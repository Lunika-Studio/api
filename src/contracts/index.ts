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

export const productSlugParamsSchema = z.object({ slug: z.string().trim().toLowerCase().max(100).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/) });
/** Konfigurasi kustomisasi yang disimpan di products.customization. */
export const customizationSchema = z.object({ pricePerExtraCharacter: z.number().int().min(0).max(100000000) }).strict();
export type ProductCustomization = z.infer<typeof customizationSchema>;
export interface ProductPhoto { src: string; alt: string }
export interface ProductDetail {
  slug: string;
  name: string;
  /** Kosong bila belum diisi; klien memakai `name`. */
  seoTitle: string;
  description: string;
  material: string;
  dimensions: string;
  productionDays: number;
  /** Harga dasar rupiah (bilangan bulat). Estimasi saja; harga final dihitung ulang server saat checkout. */
  price: number;
  hasCustomization: boolean;
  customization: ProductCustomization | null;
  availability: CatalogProduct['availability'];
  photos: ProductPhoto[];
}

export const filamentMaterials = ['PLA', 'PLA+', 'PETG', 'ABS', 'TPU'] as const;
const filamentNameSchema = z.string().trim().min(1).max(60);
const filamentHexSchema = z.string().trim().toLowerCase().regex(/^#[0-9a-f]{6}$/);
const filamentMaterialSchema = z.enum(filamentMaterials);
export const createFilamentSchema = z.object({
  name: filamentNameSchema, colorHex: filamentHexSchema, material: filamentMaterialSchema, active: z.boolean().default(true),
}).strict();
export const updateFilamentSchema = z.object({
  name: filamentNameSchema.optional(), colorHex: filamentHexSchema.optional(), material: filamentMaterialSchema.optional(), active: z.boolean().optional(),
}).strict().refine(value => Object.values(value).some(field => field !== undefined), { message: 'Minimal satu field harus diisi.' });
export const filamentParamsSchema = z.object({ id: z.uuid() });
export type CreateFilamentInput = z.infer<typeof createFilamentSchema>;
export type UpdateFilamentInput = z.infer<typeof updateFilamentSchema>;
export interface Filament { id: string; name: string; colorHex: string; material: string }
export interface FilamentList { filaments: Filament[] }
export interface AdminFilament extends Filament { active: boolean; createdAt: string }
export interface AdminFilamentList { filaments: AdminFilament[] }

const productNameSchema = z.string().trim().min(1).max(150);
const productPriceSchema = z.number().int().min(1).max(100000000);
const productFields = {
  categoryId: z.uuid().nullable(),
  seoTitle: z.string().trim().max(150),
  description: z.string().trim().max(5000),
  material: z.string().trim().max(100),
  dimensions: z.string().trim().max(100),
  productionDays: z.number().int().min(0).max(365),
  price: productPriceSchema.nullable(),
  weightGram: z.number().int().min(1).max(100000).nullable(),
  trackStock: z.boolean(),
  hasCustomization: z.boolean(),
  customization: customizationSchema.nullable(),
  active: z.boolean(),
  featured: z.boolean(),
};
export const createProductSchema = z.object({
  name: productNameSchema,
  // Slug kosong dianggap tidak diisi; server membuatnya dari nama.
  slug: z.preprocess(value => value === '' ? undefined : value, categorySlugSchema.optional()),
  categoryId: productFields.categoryId.default(null),
  seoTitle: productFields.seoTitle.default(''),
  description: productFields.description.default(''),
  material: productFields.material.default(''),
  dimensions: productFields.dimensions.default(''),
  productionDays: productFields.productionDays.default(3),
  price: productFields.price.default(null),
  weightGram: productFields.weightGram.default(null),
  trackStock: productFields.trackStock.default(false),
  hasCustomization: productFields.hasCustomization.default(false),
  customization: productFields.customization.default(null),
  active: productFields.active.default(false),
  featured: productFields.featured.default(false),
}).strict();
export const updateProductSchema = z.object({
  name: productNameSchema.optional(),
  slug: categorySlugSchema.optional(),
  ...Object.fromEntries(Object.entries(productFields).map(([key, schema]) => [key, schema.optional()])) as { [K in keyof typeof productFields]: z.ZodOptional<(typeof productFields)[K]> },
}).strict().refine(value => Object.values(value).some(field => field !== undefined), { message: 'Minimal satu field harus diisi.' });
export const productParamsSchema = z.object({ id: z.uuid() });
export type CreateProductInput = z.infer<typeof createProductSchema>;
export type UpdateProductInput = z.infer<typeof updateProductSchema>;
export interface AdminProductPhoto { id: string; url: string; alt: string; sortOrder: number }
export interface AdminProduct {
  id: string;
  name: string;
  slug: string;
  categoryId: string | null;
  categoryName: string | null;
  seoTitle: string;
  description: string;
  material: string;
  dimensions: string;
  productionDays: number;
  price: number | null;
  weightGram: number | null;
  trackStock: boolean;
  hasCustomization: boolean;
  customization: ProductCustomization | null;
  active: boolean;
  featured: boolean;
  photos: AdminProductPhoto[];
  createdAt: string;
  updatedAt: string;
}
export interface AdminProductList { products: AdminProduct[] }

export const productPhotoTypes = { 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg' } as const;
export const MAX_PRODUCT_PHOTOS = 10;
export const uploadUrlSchema = z.object({ contentType: z.enum(['image/webp', 'image/png', 'image/jpeg']) }).strict();
export const registerPhotoSchema = z.object({ path: z.string().max(200), alt: z.string().trim().max(200).default('') }).strict();
export const updatePhotoSchema = z.object({ alt: z.string().trim().max(200) }).strict();
export const reorderPhotosSchema = z.object({ photoIds: z.array(z.uuid()).min(1).max(MAX_PRODUCT_PHOTOS) }).strict();
export const photoParamsSchema = z.object({ id: z.uuid(), photoId: z.uuid() });
export interface PhotoUploadTarget { path: string; token: string }

// Minimal 4 huruf: setiap pencarian unik memakai satu hit dari kuota harian provider.
export const shippingDestinationQuerySchema = z.object({ search: z.string().trim().min(4).max(60) });
export const shippingRatesBodySchema = z.object({
  destinationId: z.number().int().positive(),
  items: z.array(z.object({ slug: z.string().trim().toLowerCase().max(100), quantity: z.number().int().min(1).max(99) }).strict()).min(1).max(50),
}).strict();
export type ShippingRatesInput = z.infer<typeof shippingRatesBodySchema>;
export interface ShippingDestination { id: number; label: string; province: string; city: string; district: string; subdistrict: string; zipCode: string }
export interface ShippingRate { courierCode: string; courierName: string; service: string; description: string; price: number; etd: string }
export interface ShippingDestinationList { destinations: ShippingDestination[] }
export interface ShippingRateList {
  rates: ShippingRate[];
  /** Berat tertagih (gram), dibulatkan ke atas per kilogram seperti kurir. */
  weightGram: number;
  /** Kapan tarif ini diambil dari provider. */
  updatedAt: string;
  /** Provider gagal dan tarif lama yang ditampilkan; harga bisa sudah berubah. */
  stale: boolean;
}

export const shippingCourierParamsSchema = z.object({ code: z.string().trim().toLowerCase().regex(/^[a-z0-9]{2,20}$/) });
export const updateShippingCourierSchema = z.object({ active: z.boolean() }).strict();
export interface AdminShippingCourier { code: string; name: string; active: boolean }
export interface AdminShippingCourierList { couriers: AdminShippingCourier[] }
