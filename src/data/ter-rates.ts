/**
 * Statutory PPh 21 TER (Tarif Efektif Rata-Rata) & Pasal 17 UU HPP tables.
 * Source: PP 58/2023 Annex A-D & PMK 168/2023.
 * All monetary bounds are whole IDR integers; rates are integer basis points (100 bps = 1.00%).
 */

export type TerCategory = 'A' | 'B' | 'C';

export type PtkpCode =
  | 'TK/0'
  | 'TK/1'
  | 'TK/2'
  | 'TK/3'
  | 'K/0'
  | 'K/1'
  | 'K/2'
  | 'K/3';

export interface PtkpEntry {
  code: PtkpCode;
  terCategory: TerCategory;
  annualAmount: number;
  description: string;
}

export interface TerBracket {
  minGross: number;
  maxGross: number | null;
  rateBps: number;
}

export interface Pasal17Bracket {
  layer: number;
  minPkp: number;
  maxPkp: number | null;
  ratePercent: number;
}

export const PTKP_TABLE: Readonly<Record<PtkpCode, PtkpEntry>> = {
  'TK/0': { code: 'TK/0', terCategory: 'A', annualAmount: 54_000_000, description: 'Tidak Kawin tanpa tanggungan' },
  'TK/1': { code: 'TK/1', terCategory: 'A', annualAmount: 58_500_000, description: 'Tidak Kawin dengan 1 tanggungan' },
  'K/0': { code: 'K/0', terCategory: 'A', annualAmount: 58_500_000, description: 'Kawin tanpa tanggungan' },
  'TK/2': { code: 'TK/2', terCategory: 'B', annualAmount: 63_000_000, description: 'Tidak Kawin dengan 2 tanggungan' },
  'TK/3': { code: 'TK/3', terCategory: 'B', annualAmount: 67_500_000, description: 'Tidak Kawin dengan 3 tanggungan' },
  'K/1': { code: 'K/1', terCategory: 'B', annualAmount: 63_000_000, description: 'Kawin dengan 1 tanggungan' },
  'K/2': { code: 'K/2', terCategory: 'B', annualAmount: 67_500_000, description: 'Kawin dengan 2 tanggungan' },
  'K/3': { code: 'K/3', terCategory: 'C', annualAmount: 72_000_000, description: 'Kawin dengan 3 tanggungan' },
};

function buildBrackets(steps: ReadonlyArray<readonly [number, number]>): readonly TerBracket[] {
  const brackets: TerBracket[] = [];
  let prevMax = -1;
  for (const [upper, bps] of steps) {
    brackets.push({
      minGross: prevMax + 1,
      maxGross: upper === Infinity ? null : upper,
      rateBps: bps,
    });
    prevMax = upper;
  }
  return brackets;
}

export const TER_MONTHLY_A: readonly TerBracket[] = buildBrackets([
  [5_400_000, 0],
  [5_650_000, 25],
  [5_950_000, 50],
  [6_300_000, 75],
  [6_750_000, 100],
  [7_500_000, 125],
  [8_550_000, 150],
  [9_650_000, 175],
  [10_050_000, 200],
  [10_350_000, 225],
  [10_700_000, 250],
  [11_050_000, 300],
  [11_600_000, 350],
  [12_500_000, 400],
  [13_750_000, 500],
  [15_100_000, 600],
  [16_950_000, 700],
  [19_750_000, 800],
  [24_150_000, 900],
  [26_450_000, 1000],
  [28_000_000, 1100],
  [30_050_000, 1200],
  [32_400_000, 1300],
  [35_400_000, 1400],
  [39_100_000, 1500],
  [43_850_000, 1600],
  [47_800_000, 1700],
  [51_400_000, 1800],
  [56_300_000, 1900],
  [62_200_000, 2000],
  [68_600_000, 2100],
  [77_500_000, 2200],
  [89_000_000, 2300],
  [103_000_000, 2400],
  [125_000_000, 2500],
  [157_000_000, 2600],
  [206_000_000, 2700],
  [337_000_000, 2800],
  [454_000_000, 2900],
  [550_000_000, 3000],
  [695_000_000, 3100],
  [910_000_000, 3200],
  [1_400_000_000, 3300],
  [Infinity, 3400],
]);

export const TER_MONTHLY_B: readonly TerBracket[] = buildBrackets([
  [6_200_000, 0],
  [6_500_000, 25],
  [6_850_000, 50],
  [7_300_000, 75],
  [9_200_000, 100],
  [10_750_000, 150],
  [11_250_000, 200],
  [11_600_000, 250],
  [12_600_000, 300],
  [13_600_000, 400],
  [14_950_000, 500],
  [16_400_000, 600],
  [18_450_000, 700],
  [21_850_000, 800],
  [26_000_000, 900],
  [27_700_000, 1000],
  [29_350_000, 1100],
  [31_450_000, 1200],
  [33_950_000, 1300],
  [37_100_000, 1400],
  [41_100_000, 1500],
  [45_800_000, 1600],
  [49_500_000, 1700],
  [53_800_000, 1800],
  [58_500_000, 1900],
  [64_000_000, 2000],
  [71_000_000, 2100],
  [80_000_000, 2200],
  [93_000_000, 2300],
  [109_000_000, 2400],
  [129_000_000, 2500],
  [163_000_000, 2600],
  [211_000_000, 2700],
  [374_000_000, 2800],
  [459_000_000, 2900],
  [555_000_000, 3000],
  [704_000_000, 3100],
  [957_000_000, 3200],
  [1_405_000_000, 3300],
  [Infinity, 3400],
]);

export const TER_MONTHLY_C: readonly TerBracket[] = buildBrackets([
  [6_600_000, 0],
  [6_950_000, 25],
  [7_350_000, 50],
  [7_800_000, 75],
  [8_850_000, 100],
  [9_800_000, 125],
  [10_950_000, 150],
  [11_200_000, 175],
  [12_050_000, 200],
  [12_950_000, 300],
  [14_150_000, 400],
  [15_550_000, 500],
  [17_050_000, 600],
  [19_500_000, 700],
  [22_700_000, 800],
  [26_600_000, 900],
  [28_100_000, 1000],
  [30_100_000, 1100],
  [32_600_000, 1200],
  [35_400_000, 1300],
  [38_900_000, 1400],
  [43_000_000, 1500],
  [47_400_000, 1600],
  [51_200_000, 1700],
  [55_800_000, 1800],
  [60_400_000, 1900],
  [66_700_000, 2000],
  [74_500_000, 2100],
  [83_200_000, 2200],
  [95_600_000, 2300],
  [110_000_000, 2400],
  [134_000_000, 2500],
  [169_000_000, 2600],
  [221_000_000, 2700],
  [390_000_000, 2800],
  [463_000_000, 2900],
  [561_000_000, 3000],
  [709_000_000, 3100],
  [965_000_000, 3200],
  [1_419_000_000, 3300],
  [Infinity, 3400],
]);

export const TER_TABLES: Readonly<Record<TerCategory, readonly TerBracket[]>> = {
  A: TER_MONTHLY_A,
  B: TER_MONTHLY_B,
  C: TER_MONTHLY_C,
};

export const TER_DAILY_BRACKETS: readonly TerBracket[] = [
  { minGross: 0, maxGross: 450_000, rateBps: 0 },
  { minGross: 450_001, maxGross: 2_500_000, rateBps: 50 },
];

export const PASAL_17_BRACKETS: readonly Pasal17Bracket[] = [
  { layer: 1, minPkp: 0, maxPkp: 60_000_000, ratePercent: 5 },
  { layer: 2, minPkp: 60_000_001, maxPkp: 250_000_000, ratePercent: 15 },
  { layer: 3, minPkp: 250_000_001, maxPkp: 500_000_000, ratePercent: 25 },
  { layer: 4, minPkp: 500_000_001, maxPkp: 5_000_000_000, ratePercent: 30 },
  { layer: 5, minPkp: 5_000_000_001, maxPkp: null, ratePercent: 35 },
];
