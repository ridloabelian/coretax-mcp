import rawRef from './djp-reference.json' with { type: 'json' };

export type FacilityTrxCode = '07' | '08';

interface DjpReferenceData {
  source: string;
  goodsServices: Record<string, string>;
  transactionCodes: Record<string, string>;
  buyerIdTypes: Record<string, string>;
  units: Record<string, string>;
  additionalInfo: Record<FacilityTrxCode, Record<string, string>>;
  facilityStamps: Record<FacilityTrxCode, Record<string, string>>;
  countries: Record<string, string>;
}

const refData = rawRef as DjpReferenceData;

export const DJP_REFERENCE_SOURCE = refData.source;

export const GOODS_SERVICES: ReadonlyMap<string, string> = new Map(
  Object.entries(refData.goodsServices),
);

export const TRANSACTION_CODES: ReadonlyMap<string, string> = new Map(
  Object.entries(refData.transactionCodes),
);

export const BUYER_ID_TYPES: ReadonlyMap<string, string> = new Map(
  Object.entries(refData.buyerIdTypes),
);

export const UNITS: ReadonlyMap<string, string> = new Map(
  Object.entries(refData.units),
);

export const COUNTRIES: ReadonlyMap<string, string> = new Map(
  Object.entries(refData.countries),
);

export const ADDITIONAL_INFO: Record<FacilityTrxCode, ReadonlyMap<string, string>> = {
  '07': new Map(Object.entries(refData.additionalInfo['07'])),
  '08': new Map(Object.entries(refData.additionalInfo['08'])),
};

export const FACILITY_STAMPS: Record<FacilityTrxCode, ReadonlyMap<string, string>> = {
  '07': new Map(Object.entries(refData.facilityStamps['07'])),
  '08': new Map(Object.entries(refData.facilityStamps['08'])),
};

export interface ReferenceSearchHit {
  category: string;
  code: string;
  description: string;
}

/**
 * Filter a ReadonlyMap of reference entries by optional substring query (case-insensitive).
 */
export function filterReferenceMap(
  category: string,
  map: ReadonlyMap<string, string>,
  query?: string,
  limit = 100,
): ReferenceSearchHit[] {
  const q = query?.trim().toLowerCase() ?? '';
  const results: ReferenceSearchHit[] = [];
  for (const [code, description] of map.entries()) {
    if (!q || code.toLowerCase().includes(q) || description.toLowerCase().includes(q)) {
      results.push({ category, code, description });
      if (results.length >= limit) break;
    }
  }
  return results;
}
