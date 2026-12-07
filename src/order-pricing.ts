import type { OrderCustomization, OrderOption } from './contracts/orders.js';
import { HttpError } from './errors.js';

export interface OrderProduct { id: string; slug: string; name: string; price: number | null; active: boolean; track_stock: boolean; has_customization: boolean; customization: { pricePerExtraCharacter?: number }; weight_gram: number | null; image_path: string | null }
export interface OrderFilament { id: string; name: string; material: string; color_hex: string }
const fontLabels: Record<string, string> = { fredoka: 'Bulat', pacifico: 'Tulisan tangan', lobster: 'Retro', anton: 'Tebal', bangers: 'Komik' };

export function priceOrderItem(product: OrderProduct, customization: OrderCustomization | null, filaments: Map<string, OrderFilament>) {
  if (!product.active || product.price === null) throw new HttpError(422, 'PRODUCT_UNAVAILABLE', 'Ada produk yang sudah tidak tersedia. Muat ulang keranjang.');
  const options: OrderOption[] = [];
  let unitPrice = product.price;
  let summary = '';
  if (!product.has_customization) {
    if (customization) throw new HttpError(422, 'INVALID_CUSTOMIZATION', 'Produk ini tidak menerima kustomisasi.');
    return { unitPrice, summary, options };
  }
  if (!customization) throw new HttpError(422, 'CUSTOMIZATION_REQUIRED', 'Desain di keranjang belum lengkap. Hapus barang lama lalu tambahkan ulang dari halaman produk.');
  const expectedSlug = { clicker: 'clicker-keychain', name: 'name-keychain', character: 'character-keychain' }[customization.kind];
  if (product.slug !== expectedSlug) throw new HttpError(422, 'INVALID_CUSTOMIZATION', 'Jenis desain tidak sesuai produk.');
  const color = (label: string, id: string) => {
    const filament = filaments.get(id);
    if (!filament) throw new HttpError(422, 'FILAMENT_UNAVAILABLE', 'Warna pilihan sudah tidak tersedia. Pilih ulang warna di halaman produk.');
    options.push({ label, value: `${filament.name} · ${filament.material}`, color: filament.color_hex });
  };
  if (customization.kind === 'clicker') {
    color('Warna keycap', customization.keyFilamentId);
    color('Warna rumah', customization.housingFilamentId);
    color('Warna huruf', customization.letterFilamentId);
  } else if (customization.kind === 'character') {
    options.push({ label: 'Karakter', value: customization.characterLabel });
    options.push({ label: 'Warna rumah', value: customization.colors.house, color: customization.colors.house });
    options.push({ label: 'Warna keycap', value: customization.colors.keycap, color: customization.colors.keycap });
    options.push({ label: 'Warna huruf', value: customization.colors.letter, color: customization.colors.letter });
  } else {
    options.push({ label: 'Font', value: fontLabels[customization.fontKey] });
    color('Warna badan', customization.bodyFilamentId);
    color('Warna font dan gantungan', customization.fontFilamentId);
  }
  const extra = product.customization.pricePerExtraCharacter ?? 0;
  if (!Number.isInteger(extra) || extra < 0) throw new HttpError(422, 'PRICE_UNAVAILABLE', 'Harga kustomisasi belum tersedia.');
  const count = customization.text.replace(/ /g, '').length;
  unitPrice += (count - 1) * extra;
  if (!Number.isSafeInteger(unitPrice) || unitPrice > 100000000) throw new HttpError(422, 'PRICE_UNAVAILABLE', 'Harga desain ini belum bisa diproses.');
  summary = `Teks: ${customization.text}`;
  return { unitPrice, summary, options };
}
