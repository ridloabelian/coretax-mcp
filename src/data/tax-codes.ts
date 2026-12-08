import rawKop from './djp-kop.json' with { type: 'json' };

export const BPU_TAX_CERTIFICATES = [
  'N/A',
  'TaxExAr22',
  'TaxExAr23',
  'TaxExIntDep',
  'TaxExIntPhtb',
  'DTP',
  'PP23',
  'ETC',
] as const;

export const BPU_DOCUMENTS = [
  'Announcement',
  'CommercialInvoice',
  'Contract',
  'CurrentAccount',
  'Decree',
  'DeedOfEngagement',
  'DeedOfGeneral',
  'Other',
  'OtherFacilityDoc',
  'PaymentProof',
  'StatementLetter',
  'TaxInvoice',
  'TaxRegulationDoc',
  'TradeConfirmation',
] as const;

export const BPU_GOV_TREASURER_OPTS = ['N/A', 'Imprest', 'Direct'] as const;

export const BPMP_TAX_CERTIFICATES = ['N/A', 'DTP', 'ETC', 'SKB', 'TaxExAr21'] as const;

export const BPNR_TAX_CERTIFICATES = ['N/A', 'COD', 'DTP', 'ETC'] as const;

export interface TaxObjectCodeEntry {
  code: string;
  article: string;
  name: string;
  defaultRatePercent: number | null;
  final: boolean;
  forBppu?: boolean;
  forBpnr?: boolean;
  deemedPercent?: number;
  note?: string;
}

export const TAX_OBJECT_CODES: readonly TaxObjectCodeEntry[] = rawKop as TaxObjectCodeEntry[];

export const TAX_OBJECT_CODE_SET: ReadonlySet<string> = new Set(TAX_OBJECT_CODES.map((x) => x.code));

export const BPPU_CODE_SET: ReadonlySet<string> = new Set(
  TAX_OBJECT_CODES.filter((x) => x.forBppu).map((x) => x.code),
);

export const BPNR_CODE_SET: ReadonlySet<string> = new Set(
  TAX_OBJECT_CODES.filter((x) => x.forBpnr).map((x) => x.code),
);

export interface KapKjsEntry {
  kap: string;
  kjs: string;
  code: string;
  taxType: string;
  description: string;
}

export const KAP_KJS_CODES: readonly KapKjsEntry[] = [
  { kap: '411211', kjs: '100', code: '411211-100', taxType: 'PPN Dalam Negeri', description: 'Setoran Masa PPN Dalam Negeri' },
  { kap: '411211', kjs: '900', code: '411211-900', taxType: 'PPN Dalam Negeri', description: 'Pemungut PPN Non-Bendahara Pemerintah' },
  { kap: '411121', kjs: '100', code: '411121-100', taxType: 'PPh Pasal 21', description: 'Masa PPh Pasal 21' },
  { kap: '411124', kjs: '100', code: '411124-100', taxType: 'PPh Pasal 23', description: 'Masa PPh Pasal 23 (Sewa Harta, Hadiah, Lainnya)' },
  { kap: '411124', kjs: '104', code: '411124-104', taxType: 'PPh Pasal 23', description: 'Masa PPh Pasal 23 atas Jasa' },
  { kap: '411128', kjs: '403', code: '411128-403', taxType: 'PPh Pasal 4(2)', description: 'Persewaan Tanah dan/atau Bangunan' },
  { kap: '411128', kjs: '409', code: '411128-409', taxType: 'PPh Pasal 4(2)', description: 'Jasa Konstruksi' },
  { kap: '411128', kjs: '420', code: '411128-420', taxType: 'PPh Final UMKM', description: 'PPh Final PP 23/2018 jo. PP 55/2022 Setor Sendiri' },
  { kap: '411126', kjs: '100', code: '411126-100', taxType: 'PPh Pasal 25 Badan', description: 'Angsuran Masa PPh Pasal 25 Badan' },
  { kap: '411126', kjs: '200', code: '411126-200', taxType: 'PPh Pasal 29 Badan', description: 'Pelunasan SPT Tahunan PPh Badan' },
];

export interface CoretaxDeadlineRule {
  obligation: string;
  deadline: string;
  legalBasis: string;
  notes: string;
}

export const CORETAX_DEADLINES: readonly CoretaxDeadlineRule[] = [
  {
    obligation: 'Upload & Approval e-Faktur Pajak',
    deadline: 'Maksimal tanggal 20 bulan berikutnya setelah Masa Pajak dibuatnya Faktur Pajak',
    legalBasis: 'PER-11/PJ/2025 Pasal 43-44',
    notes: 'Nomor Seri Faktur Pajak (NSFP) 17 digit diberikan otomatis oleh Coretax saat upload & approve; tidak ada permintaan jatah NSFP manual.',
  },
  {
    obligation: 'Faktur Pajak Gabungan',
    deadline: 'Paling lama akhir bulan kalender penyerahan',
    legalBasis: 'PER-11/PJ/2025 Pasal 32',
    notes: 'Untuk pembeli yang sama dalam satu bulan kalender.',
  },
  {
    obligation: 'Penyetoran PPh Masa (21/23/4(2)/Unifikasi)',
    deadline: 'Tanggal 15 bulan berikutnya (geser ke hari kerja berikutnya bila libur)',
    legalBasis: 'PMK 81/2024 Pasal 94 & 100',
    notes: 'Menggantikan aturan lama tanggal 10 pada sistem pra-Coretax.',
  },
  {
    obligation: 'Pelaporan SPT Masa PPh 21/26 & PPh Unifikasi',
    deadline: 'Tanggal 20 bulan berikutnya',
    legalBasis: 'UU KUP Pasal 3(3)(a) & PER-11/PJ/2025',
    notes: 'Gunakan BPMP (MmPayrollBulk) untuk Jan-Nov dan BPA1 untuk Masa Pajak Terakhir/Desember.',
  },
  {
    obligation: 'Penyetoran & Pelaporan SPT Masa PPN',
    deadline: 'Akhir bulan berikutnya (setor sebelum lapor SPT Masa PPN)',
    legalBasis: 'UU PPN Pasal 15A(2) & PMK 81/2024 Pasal 94(3)',
    notes: 'Aturan pembetulan berurutan/kompensasi mengikuti PER-12/PJ/2026 (berlaku sejak 1 Oktober 2026).',
  },
  {
    obligation: 'Masa Berlaku Kode Billing Pajak',
    deadline: '336 jam (14 x 24 jam) sejak diterbitkan',
    legalBasis: 'PER-8/PJ/2026 Pasal I',
    notes: 'Kadaluarsa kode billing tidak memperpanjang jatuh tempo hukum penyetoran pajak.',
  },
  {
    obligation: 'Penyampaian BPA1 / BPA2 ke Pegawai',
    deadline: 'Maksimal 1 bulan setelah Masa Pajak Terakhir berakhir',
    legalBasis: 'PER-12/PJ/2026 Pasal 6-7',
    notes: 'Termasuk pegawai yang berhenti/resign di tengah tahun pajak.',
  },
  {
    obligation: 'SPT Tahunan PPh Badan / Orang Pribadi',
    deadline: 'OP: 3 bulan setelah akhir tahun pajak (31 Maret); Badan: 4 bulan (30 April)',
    legalBasis: 'PER-3/PJ/2026 Pasal 4-6 & PMK 81/2024 Pasal 95',
    notes: 'Pembayaran PPh 29 wajib dilakukan sebelum lapor meskipun ada pemberitahuan perpanjangan (maks 2 bulan).',
  },
  {
    obligation: 'Retensi Dokumen & Data Elektronik Perpajakan',
    deadline: '10 tahun di Indonesia',
    legalBasis: 'UU KUP Pasal 28(11)',
    notes: 'Simpan XML tervalidasi, PDF, NTPN, dan Bukti Penerimaan Elektronik (BPE).',
  },
];
