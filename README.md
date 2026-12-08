# coretax-mcp

[![CI](https://github.com/ridloabelian/coretax-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/ridloabelian/coretax-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-339933.svg)](https://nodejs.org/)

**Offline deterministic MCP server, CLI, and TypeScript library for Indonesian General PKP Coretax DJP workflows.**

Dirancang untuk **Pengusaha Kena Pajak (PKP)** di Indonesia agar asisten AI (Claude Desktop, Cursor, Antigravity, Claude Code) dapat menghitung pajak secara deterministik, memvalidasi data sebelum ditolak portal, serta menghasilkan dan mengaudit berkas XML resmi Coretax DJP — tanpa halusinasi aritmetika dan tanpa mengirim kredensial sensitif ke pihak mana pun.

---

## Batasan Keamanan & Hukum (Security & Legal Boundary)

- **100% Offline & Deterministik:** Seluruh perhitungan memakai aritmetika integer/BigInt (Rupiah/sen dan *basis points*), tidak pernah melakukan *scraping*, bypass CAPTCHA/login, atau koneksi langsung ke `coretaxdjp.pajak.go.id`.
- **Zero Credential Storage:** Tidak pernah meminta, menyimpan, atau meneruskan *password*, *passphrase* sertifikat elektronik, OTP, atau *private key* wajib pajak.
- **Human-in-the-Loop:** Output XML siap diunggah secara manual oleh petugas pajak berwenang di portal Coretax DJP atau diteruskan ke penyedia PJAP resmi berlisensi.
- **XXE & Data Guard:** Parser menolak deklarasi `<!DOCTYPE` / `<!ENTITY`, mempertahankan *leading zero* pada NPWP 16 digit / NITKU 22 digit / Nomor Faktur 17 digit, serta menolak nilai `NaN`, `Infinity`, karakter kontrol XML, dan format tanggal ambigu AS (`M/D/YYYY`).

---

## Fitur Utama (General PKP v0.1)

1. **e-Faktur Pajak Keluaran (`TaxInvoiceBulk`)**
   - Kalkulasi **PMK 131/2024** (`OtherTaxBase = 11/12 × DPP`, tarif PPN 12%, atau skema barang mewah 12% + PPnBM).
   - Validasi penuh aturan templat DJP `v1.6.1`: NPWP/NIK 16 digit, ID TKU 22 digit, 254 kode negara (`IDN` vs `IND` warning), 39 kode satuan (`UM.0001..UM.0039`), kode keterangan tambahan (`TD.005xx`) & cap fasilitas (`TD.011xx`) khusus transaksi `07`/`08`, serta konversi dari 2 lembar CSV (`Faktur` + `DetailFaktur`).
   - Output XML identik dengan contoh resmi DJP (`Sample Faktur PK Template v.1.4.xml`, termasuk tag `<BuyerAdress>`).
2. **Retur Faktur Pajak Masukan (`InputTaxInvoiceReturn`)**
   - Validasi nomor faktur 17 digit (`PER-11/PJ/2025` Pasal 37), konversi otomatis tanggal retur ke `DD-MM-YYYY`, serta perhitungan otomatis header & `<FooterRow>`.
3. **e-Bupot Unifikasi (`BpuBulk`)**
   - Pembuatan & validasi bukti potong PPh 4(2), 15, 22, 23 dengan validasi format Kode Objek Pajak `NN-NNN-NN`, NITKU 22 digit pemotong & penerima, dukungan `<SP2DNumber xsi:nil="true"/>`, serta pengecekan `WithholdingDate` terhadap masa pajak.
4. **PPh Pasal 21 (`PP 58/2023`, `PMK 168/2023`, `PER-12/PJ/2026`)**
   - Kalkulator deterministik: **TER Bulanan Kategori A/B/C** (lengkap 0%–34% + opsi *Gross-Up*), **Rekonsiliasi Masa Pajak Terakhir / Desember** (Biaya Jabatan + PTKP + 5 lapisan Pasal 17 UU HPP), **Bukan Pegawai / Tenaga Ahli** (50% bruto × Pasal 17), dan **Pekerja Harian**.
   - Generator XML **BPMP (`MmPayrollBulk`)** dengan auto-lookup tarif TER + peringatan masa Desember (harus BPA1), dan **BP21 (`Bp21Bulk`)**.
5. **Rekonsiliasi SPT Masa PPN**
   - Konsolidasi Pajak Keluaran vs Pajak Masukan vs Retur + kompensasi masa sebelumnya, dengan pemisahan otomatis PK dipungut pemungut (`02`/`03`), tidak dipungut (`07`), dan dibebaskan (`08`) agar tidak masuk PPN Kurang Bayar sendiri.
6. **Audit XML, Validator Identitas, & Lookup Referensi DJP**
   - Deteksi otomatis jenis XML Coretax (`TaxInvoiceBulk`, `InputTaxInvoiceReturn`, `BpuBulk`, `MmPayrollBulk`, `Bp21Bulk`), konversi NPWP 15→16 digit (menolak penambahan nol mekanis untuk OP Dalam Negeri sesuai aturan NIK-NPWP DJP), serta lookup kode transaksi, satuan, negara, KOP, KAP-KJS, dan jatuh tempo (`PMK 81/2024`, `PER-11/PJ/2025`, `PER-3/PJ/2026`, `PER-8/PJ/2026`, `PER-12/PJ/2026`).

---

## Instalasi & Konfigurasi MCP

### Jalankan Langsung via `npx` / CLI

```bash
# Mode stdio MCP (default, untuk Claude Desktop / Cursor / Antigravity)
npx -y github:ridloabelian/coretax-mcp

# Atau clone & build lokal:
git clone https://github.com/ridloabelian/coretax-mcp.git
cd coretax-mcp
npm install && npm run build

# Mode Streamable HTTP (stateless remote/LAN MCP)
node dist/cli.js --http --port 3100

# Audit file XML dari terminal:
node dist/cli.js audit path/to/faktur.xml
```

### Claude Desktop (`claude_desktop_config.json`) / Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "coretax": {
      "command": "npx",
      "args": ["-y", "github:ridloabelian/coretax-mcp"]
    }
  }
}
```

### Claude Code / Antigravity CLI

```bash
# Lokal setelah build:
claude mcp add coretax -- node /path/to/coretax-mcp/dist/cli.js
```

### Streamable HTTP (`POST /mcp`)

Untuk server bersama (opsional pasang token bearer via `CORETAX_MCP_TOKEN`):

```bash
CORETAX_MCP_TOKEN="rahasia-tim-pajak" node dist/cli.js --http --host 127.0.0.1 --port 3100
```

Endpoint tersedia:
- `POST /mcp` — MCP JSON-RPC 2.0 (stateless Streamable HTTP)
- `GET /healthz` — Health check JSON

---

## Daftar 12 MCP Tools & 3 Resources

| Tool | Fungsi Utama |
|---|---|
| `faktur_calculate_ppn` | Hitung DPP, DPP Nilai Lain (`11/12` PMK 131/2024), PPN 12%, & PPnBM |
| `faktur_validate` | Preflight validation batch Faktur Pajak Keluaran tanpa melempar error |
| `faktur_generate_xml` | Generate XML `TaxInvoiceBulk` dari JSON atau CSV `Faktur` + `DetailFaktur` |
| `retur_generate_xml` | Generate XML `InputTaxInvoiceReturn` (Retur Faktur Pajak Masukan) |
| `bupot_unifikasi_generate_xml` | Generate XML `BpuBulk` (e-Bupot Unifikasi PPh 4(2)/15/22/23) |
| `pph21_calculate` | Hitung PPh 21 (`ter_monthly`, `december_reconciliation`, `non_employee`, `daily`) |
| `pph21_bpmp_generate_xml` | Generate XML `MmPayrollBulk` (BPMP Pegawai Tetap, auto-lookup TER) |
| `pph21_bp21_generate_xml` | Generate XML `Bp21Bulk` (Bukan Pegawai / Tidak Tetap) |
| `coretax_parse_and_audit_xml` | Parse aman & audit kepatuhan terhadap semua jenis XML Coretax di atas |
| `spt_ppn_reconcile` | Rekonsiliasi SPT Masa PPN (PK vs PM vs Retur vs Kompensasi) |
| `coretax_validate_identifier` | Validasi NPWP 16, NITKU 22, Faktur 17 digit, & konversi NPWP 15→16 |
| `coretax_lookup_reference` | Cari referensi DJP v1.6.1, KOP `NN-NNN-NN`, KAP-KJS, & jatuh tempo |

**MCP Resources:**
- `coretax://reference/deadlines`
- `coretax://reference/faktur-rules`
- `coretax://reference/ter-tables`

---

## English Summary

`coretax-mcp` is an open-source (MIT), strictly offline, deterministic MCP server, CLI, and TypeScript library built for Indonesian VAT-registered businesses (**PKP**) using DJP's **Coretax** system. It produces DJP-compliant bulk XML files (`TaxInvoiceBulk`, `InputTaxInvoiceReturn`, `BpuBulk`, `MmPayrollBulk`, `Bp21Bulk`), runs exact integer/BigInt VAT (PMK 131/2024) and PPh 21 TER (PP 58/2023) math, and reconciles monthly VAT returns without ever touching taxpayer credentials or connecting to DJP portals.

---

## Kredit & Referensi Terbuka (Acknowledgments)

- Struktur templat resmi & tabel rujukan DJP (`Sample Faktur PK Template v.1.4.xml`, `v.1.6.1.xlsx`, `BPPU`, `BPMP`, `Retur`) dari [pajak.go.id](https://www.pajak.go.id/reformdjp/coretax/template-xml-dan-converter-excel-ke-xml).
- Karya komunitas open-source perpajakan Indonesia yang menginspirasi penyusunan spesifikasi & pengujian lintas skema: [`FSA-G/coretax-xml`](https://github.com/FSA-G/coretax-xml), [`Tristan-tech-ai/nadi`](https://github.com/Tristan-tech-ai/nadi), [`IndoERP/ERPForAll`](https://github.com/IndoERP/ERPForAll), [`DirzyAdam/pajakai-copilot`](https://github.com/DirzyAdam/pajakai-copilot), dan [`openaccountants/openaccountants`](https://github.com/openaccountants/openaccountants).
- *Disclaimer:* Proyek independen dan tidak berafiliasi dengan Direktorat Jenderal Pajak (DJP). Selalu tinjau dokumen XML bersama konsultan/tim pajak berwenang sebelum diunggah ke portal Coretax.
