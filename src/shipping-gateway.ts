import { z } from 'zod';
import type { ShippingDestination, ShippingRate } from './contracts/index.js';

/** Panggilan API ongkir yang dibutuhkan API, di balik antarmuka supaya provider bisa diganti dan tes tidak menyentuh jaringan. */
export interface ShippingGateway {
  searchDestinations(search: string): Promise<ShippingDestination[]>;
  calculate(input: { originId: number; destinationId: number; weightGram: number; couriers: string }): Promise<ShippingRate[]>;
}

export class ShippingGatewayError extends Error {
  constructor(public reason: 'rate_limited' | 'failed') { super(`Shipping gateway: ${reason}`); }
}

const BASE_URL = 'https://rajaongkir.komerce.id/api/v1';
const TIMEOUT_MS = 8000;

const destinationSchema = z.object({
  id: z.coerce.number().int().positive(),
  label: z.string(),
  province_name: z.string().default(''),
  city_name: z.string().default(''),
  district_name: z.string().default(''),
  subdistrict_name: z.string().default(''),
  zip_code: z.coerce.string().default(''),
});
const rateSchema = z.object({
  name: z.string(),
  code: z.string(),
  service: z.string(),
  description: z.string().default(''),
  cost: z.coerce.number().int().min(0),
  etd: z.coerce.string().default(''),
});
const envelope = z.object({ data: z.array(z.unknown()).nullable() });

// Layanan kargo, trucking, dan dokumen ikut dikembalikan provider tetapi tidak cocok untuk paket kecil (harga bisa ratusan ribu).
const NON_PARCEL = /trucking|cargo|kargo|document|dokumen|big\s*pa?c?k(?:age)?|^jtr|^big$|^dok$|^mic$/i;
const isParcelService = (rate: { service: string; description: string }) => !NON_PARCEL.test(rate.service) && !NON_PARCEL.test(rate.description);

// RajaOngkir/Komerce: kunci di header `key`; 404 pada pencarian dan 400 pada hitung ongkir berarti "tidak ada data", bukan galat.
export function komerceShippingGateway(apiKey: string, fetchImpl: typeof fetch = fetch): ShippingGateway {
  const request = async (path: string, init: RequestInit = {}) => {
    let response: Response;
    try {
      response = await fetchImpl(`${BASE_URL}/${path}`, { ...init, headers: { key: apiKey, Accept: 'application/json', ...init.headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new ShippingGatewayError('failed');
    }
    if (response.status === 429) throw new ShippingGatewayError('rate_limited');
    return response;
  };
  const rows = async (response: Response) => {
    try {
      return envelope.parse(await response.json()).data ?? [];
    } catch {
      throw new ShippingGatewayError('failed');
    }
  };

  return {
    async searchDestinations(search) {
      const response = await request(`destination/domestic-destination?${new URLSearchParams({ search, limit: '10', offset: '0' })}`);
      if (response.status === 404) return [];
      if (!response.ok) throw new ShippingGatewayError('failed');
      return (await rows(response)).flatMap(row => {
        const parsed = destinationSchema.safeParse(row);
        return parsed.success ? [{
          id: parsed.data.id, label: parsed.data.label, province: parsed.data.province_name, city: parsed.data.city_name,
          district: parsed.data.district_name, subdistrict: parsed.data.subdistrict_name, zipCode: parsed.data.zip_code,
        }] : [];
      });
    },
    async calculate({ originId, destinationId, weightGram, couriers }) {
      const response = await request('calculate/domestic-cost', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ origin: String(originId), destination: String(destinationId), weight: String(weightGram), courier: couriers }),
      });
      if (response.status === 400) return [];
      if (!response.ok) throw new ShippingGatewayError('failed');
      return (await rows(response)).flatMap(row => {
        const parsed = rateSchema.safeParse(row);
        return parsed.success && isParcelService(parsed.data) ? [{
          courierCode: parsed.data.code, courierName: parsed.data.name, service: parsed.data.service,
          description: parsed.data.description, price: parsed.data.cost, etd: parsed.data.etd,
        }] : [];
      });
    },
  };
}
