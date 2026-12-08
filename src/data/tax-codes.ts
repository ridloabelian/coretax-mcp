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

export interface TaxObjectCodeEntry {
  code: string;
  article: string;
  name: string;
  defaultRatePercent: number | null;
  final: boolean;
  note?: string;
}

export const TAX_OBJECT_CODES: readonly TaxObjectCodeEntry[] = [
  // PPh 23
  { code: '24-100-01', article: 'PPh 23', name: 'Hadiah, penghargaan, bonus selain objek PPh 21', defaultRatePercent: 15, final: false },
  { code: '24-100-02', article: 'PPh 23', name: 'Sewa dan penghasilan lain sehubungan dengan penggunaan harta (selain tanah/bangunan)', defaultRatePercent: 2, final: false },
  { code: '24-100-03', article: 'PPh 23', name: 'Royalti', defaultRatePercent: 15, final: false },
  { code: '24-104-01', article: 'PPh 23', name: 'Jasa Teknik', defaultRatePercent: 2, final: false },
  { code: '24-104-02', article: 'PPh 23', name: 'Jasa Manajemen', defaultRatePercent: 2, final: false },
  { code: '24-104-03', article: 'PPh 23', name: 'Jasa Konsultan', defaultRatePercent: 2, final: false },
  { code: '24-104-04', article: 'PPh 23', name: 'Jasa Penilai (Appraisal)', defaultRatePercent: 2, final: false },
  { code: '24-104-06', article: 'PPh 23', name: 'Jasa Akuntansi, Pembukuan, dan Atestasi Laporan Keuangan', defaultRatePercent: 2, final: false },
  { code: '24-104-07', article: 'PPh 23', name: 'Jasa Hukum', defaultRatePercent: 2, final: false },
  { code: '24-104-08', article: 'PPh 23', name: 'Jasa Arsitektur', defaultRatePercent: 2, final: false },
  { code: '24-104-12', article: 'PPh 23', name: 'Jasa Periklanan / Pembuatan Sarana Promosi', defaultRatePercent: 2, final: false },
  { code: '24-104-20', article: 'PPh 23', name: 'Jasa Penyelenggara Kegiatan / Event Organizer', defaultRatePercent: 2, final: false },
  { code: '24-104-26', article: 'PPh 23', name: 'Jasa Instalasi / Pemasangan', defaultRatePercent: 2, final: false },
  { code: '24-104-27', article: 'PPh 23', name: 'Jasa Perawatan / Perbaikan / Pemeliharaan', defaultRatePercent: 2, final: false },
  { code: '24-104-31', article: 'PPh 23', name: 'Jasa Maklon', defaultRatePercent: 2, final: false },
  { code: '24-104-34', article: 'PPh 23', name: 'Jasa Katering atau Tata Boga', defaultRatePercent: 2, final: false },
  { code: '24-104-47', article: 'PPh 23', name: 'Jasa Pembuatan dan/atau Pengelolaan Website & Aplikasi IT', defaultRatePercent: 2, final: false },
  { code: '24-104-50', article: 'PPh 23', name: 'Jasa Freight Forwarding', defaultRatePercent: 2, final: false },
  // PPh 4(2) Final
  { code: '28-403-02', article: 'PPh 4(2)', name: 'Persewaan Tanah dan/atau Bangunan', defaultRatePercent: 10, final: true },
  { code: '28-409-08', article: 'PPh 4(2)', name: 'Jasa Konstruksi Pelaksanaan (Kualifikasi Usaha Kecil)', defaultRatePercent: 1.75, final: true },
  { code: '28-409-09', article: 'PPh 4(2)', name: 'Jasa Konstruksi Pelaksanaan (Tidak Memiliki Sertifikat Badan Usaha)', defaultRatePercent: 4, final: true },
  { code: '28-409-10', article: 'PPh 4(2)', name: 'Jasa Konstruksi Pelaksanaan (Kualifikasi Menengah/Besar)', defaultRatePercent: 2.65, final: true },
  { code: '28-409-12', article: 'PPh 4(2)', name: 'Jasa Konsultansi Konstruksi (Memiliki Sertifikat Badan Usaha)', defaultRatePercent: 3.5, final: true },
  { code: '28-409-13', article: 'PPh 4(2)', name: 'Jasa Konsultansi Konstruksi (Tidak Memiliki Sertifikat)', defaultRatePercent: 6, final: true },
  { code: '28-423-01', article: 'PPh 4(2) UMKM', name: 'Penghasilan Usaha Peredaran Bruto Tertentu (PP 55/2022 - Dipotong Pemotong)', defaultRatePercent: 0.5, final: true, note: 'Gunakan TaxCertificate PP23 bila lawan transaksi menyerahkan Surat Keterangan PP 55/2022 (cek juga perubahan PP 20/2026 untuk badan)' },
  // PPh 15 & PPh 22
  { code: '28-410-01', article: 'PPh 15', name: 'Imbalan Jasa Pelayaran Dalam Negeri', defaultRatePercent: 1.2, final: true },
  { code: '22-100-07', article: 'PPh 22', name: 'Pembelian Barang oleh Instansi Pemerintah / Bendahara', defaultRatePercent: 1.5, final: false },
  { code: '22-100-09', article: 'PPh 22', name: 'Pembelian Barang oleh BUMN Tertentu', defaultRatePercent: 1.5, final: false },
  // PPh 21
  { code: '21-100-01', article: 'PPh 21', name: 'Pegawai Tetap', defaultRatePercent: null, final: false, note: 'Tarif mengikuti TER Bulanan PP 58/2023 (Jan-Nov) dan Pasal 17 (Desember)' },
  { code: '21-100-02', article: 'PPh 21', name: 'Penerima Pensiun Berkala', defaultRatePercent: null, final: false },
  { code: '21-100-03', article: 'PPh 21', name: 'Pegawai Tidak Tetap / Tenaga Kerja Lepas (Harian/Mingguan/Satuan/Borongan)', defaultRatePercent: null, final: false },
  { code: '21-100-05', article: 'PPh 21', name: 'Imbalan kepada Distributor Perusahaan Pemasaran Berjenjang', defaultRatePercent: null, final: false },
  { code: '21-100-06', article: 'PPh 21', name: 'Imbalan kepada Petugas Dinas Luar Asuransi', defaultRatePercent: null, final: false },
  { code: '21-100-07', article: 'PPh 21', name: 'Imbalan kepada Bukan Pegawai (Tenaga Ahli / Freelancer)', defaultRatePercent: null, final: false, note: 'DPP 50% penghasilan bruto x tarif Pasal 17 UU HPP' },
  { code: '21-100-08', article: 'PPh 21', name: 'Peserta Kegiatan', defaultRatePercent: null, final: false },
  { code: '21-100-09', article: 'PPh 21', name: 'Bukan Pegawai Lainnya', defaultRatePercent: null, final: false },
  { code: '21-100-10', article: 'PPh 21', name: 'Imbalan kepada Dewan Komisaris / Pengawas yang Bukan Pegawai Tetap', defaultRatePercent: null, final: false },
  { code: '21-100-35', article: 'PPh 21', name: 'Pegawai Tidak Tetap yang Dibayar Secara Bulanan', defaultRatePercent: null, final: false },
];

export const TAX_OBJECT_CODE_SET: ReadonlySet<string> = new Set(TAX_OBJECT_CODES.map((x) => x.code));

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
