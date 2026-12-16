# coretax-mcp

[![CI](https://github.com/ridloabelian/coretax-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/ridloabelian/coretax-mcp/actions/workflows/ci.yml)
[![Release](https://github.com/ridloabelian/coretax-mcp/actions/workflows/release.yml/badge.svg)](https://github.com/ridloabelian/coretax-mcp/actions/workflows/release.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-339933.svg)](https://nodejs.org/)
[![ridloabelian/coretax-mcp MCP server](https://glama.ai/mcp/servers/ridloabelian/coretax-mcp/badges/score.svg)](https://glama.ai/mcp/servers/ridloabelian/coretax-mcp)

**Offline deterministic MCP server, CLI, and TypeScript library for Indonesian General PKP Coretax DJP workflows.**

Dirancang untuk **Pengusaha Kena Pajak (PKP)** di Indonesia agar asisten AI (Claude Desktop, Cursor, Antigravity, Claude Code) dapat menghitung pajak secara deterministik, memvalidasi data sebelum ditolak portal, mengonversi workbook Excel (`.xlsx`) / CSV ke XML dua arah, serta mengaudit berkas XML resmi Coretax DJP — tanpa halusinasi aritmetika dan tanpa mengirim kredensial sensitif ke pihak mana pun.

---

## Arsitektur Alur Kerja

```mermaid
flowchart LR
  A["Asisten AI atau CLI"] -->|"MCP stdio / HTTP / CLI"| B["coretax-mcp Server"]
  C["JSON / CSV / XLSX / XML"] --> B
  B --> D["Engine Deterministik BigInt"]
  D --> E["Validator Skema DJP & Guard XXE"]
  E --> F["XML Bulk Coretax, XLSX, & Audit JSON"]
  F -->|"Tinjau Manusia"| G["Portal Coretax DJP atau PJAP Resmi"]
```

---

## Batasan Keamanan & Hukum (Security & Legal Boundary)

- **100% Offline & Deterministik:** Seluruh perhitungan memakai aritmetika integer/BigInt (Rupiah/sen dan *basis points*), tidak pernah melakukan *scraping*, bypass CAPTCHA/login, atau koneksi langsung ke `coretaxdjp.pajak.go.id`.
- **Zero Credential Storage:** Tidak pernah meminta, menyimpan, atau meneruskan *password*, *passphrase* sertifikat elektronik, OTP, atau *private key* wajib pajak.
- **Human-in-the-Loop:** Output XML siap ditinjau secara manual oleh tim/konsultan pajak berwenang sebelum diunggah ke portal Coretax DJP atau diteruskan ke penyedia PJAP resmi berlisensi.
- **XXE & Data Guard:** Parser menolak deklarasi `<!DOCTYPE` / `<!ENTITY`, mempertahankan *leading zero* pada NPWP 16 digit / NITKU 22 digit / Nomor Faktur 17 digit, serta menolak nilai `NaN`, `Infinity`, angka negatif, karakter kontrol XML, dan format tanggal ambigu AS (`M/D/YYYY`).
- **XLSX Base64 & HTTP Guard:** Konverter `coretax_xlsx_to_xml` dan `coretax_xml_to_xlsx` memproses `.xlsx` sepenuhnya di memori menggunakan payload `base64` (tanpa mengakses path filesystem lokal lewat remote MCP call) dan mendukung autentikasi Bearer token `CORETAX_MCP_TOKEN` saat mode `--http` aktif.

---

## Fitur Utama (General PKP v0.2)

1. **e-Faktur Pajak Keluaran (`TaxInvoiceBulk`)**
   - Kalkulasi **PMK 131/2024** (`OtherTaxBase = 11/12 × DPP`, tarif PPN 12%, atau skema barang mewah 12% + PPnBM).
   - Validasi aturan templat DJP `v1.6.1`: NPWP/NIK 16 digit, ID TKU 22 digit, kode negara (`IDN` vs `IND` warning), kode satuan (`UM.0001..UM.0039`), kode keterangan tambahan (`TD.005xx`) & cap fasilitas (`TD.011xx`) khusus transaksi `07`/`08`, serta impor 2 lembar CSV (`Faktur` 18-kolom + `DetailFaktur` dengan baris sentinel `END`).
   - Output XML identik dengan contoh resmi DJP (`Sample Faktur PK Template v.1.4.xml`, termasuk tag `<BuyerAdress>`).
2. **Retur Faktur Pajak Masukan (`InputTaxInvoiceReturn`)**
   - Validasi nomor faktur 17 digit (`PER-11/PJ/2025` Pasal 37), konversi otomatis tanggal retur ke `DD-MM-YYYY`, serta perhitungan otomatis header & `<FooterRow>`.
3. **e-Bupot Unifikasi (`BpuBulk`) & Non-Residen PPh 26 (`BpnrBulk`)**
   - **BPPU (`BpuBulk`):** Bukti potong PPh 4(2), 15, 22, 23 dengan validasi format Kode Objek Pajak `NN-NNN-NN`, NITKU 22 digit pemotong & penerima, `<SP2DNumber xsi:nil="true"/>`, serta pengecekan `WithholdingDate` terhadap masa pajak.
   - **BPNR (`BpnrBulk`):** Bukti potong PPh Pasal 26 Subjek Pajak Luar Negeri dengan urutan 23 elemen resmi (`CounterpartCountry`, `COD`/DGT, `Deemed`, `Rate`, `GovTreasurerOpt`, dan field opsional `xsi:nil="true"`).
4. **PPh Pasal 21 (`PP 58/2023`, `PMK 168/2023`, `PER-12/PJ/2026`)**
   - Kalkulator deterministik: **TER Bulanan Kategori A/B/C** (lengkap 0%–34% + opsi *Gross-Up*), **Rekonsiliasi Masa Pajak Terakhir / Desember** (Biaya Jabatan + PTKP + 5 lapisan Pasal 17 UU HPP), **Bukan Pegawai / Tenaga Ahli** (50% bruto × Pasal 17), dan **Pekerja Harian**.
   - Generator XML **BPMP (`MmPayrollBulk`)** bulanan dengan auto-lookup TER, **BP21 (`Bp21Bulk`)** Bukan Pegawai/Tidak Tetap, dan **BPA1 (`A1Bulk`)** tahunan 27 elemen pegawai tetap.
5. **Konverter Dua Arah XLSX ↔ XML Coretax**
   - Konversi langsung templat Excel resmi DJP (`.xlsx`) menjadi XML Coretax tervalidasi (`coretax_xlsx_to_xml` / CLI `xlsx-to-xml`) maupun ekspor balik XML Coretax ke workbook `.xlsx` siap sunting (`coretax_xml_to_xlsx` / CLI `xml-to-xlsx`).
6. **Rekonsiliasi SPT Masa PPN, Audit XML, Validator Identitas, & Lookup Referensi DJP**
   - Rekonsiliasi PK vs PM vs Retur + kompensasi masa sebelumnya (otomatis memisahkan `02`/`03`/`07`/`08`), audit lintas 7 tipe XML Coretax (`TaxInvoiceBulk`, `InputTaxInvoiceReturn`, `BpuBulk`, `BpnrBulk`, `MmPayrollBulk`, `Bp21Bulk`, `A1Bulk`), konversi NPWP 15→16 digit (menolak penambahan nol mekanis untuk OP Dalam Negeri), serta lookup kode referensi dan jatuh tempo (`PMK 81/2024`, `PER-11/PJ/2025`, `PER-3/PJ/2026`, `PER-8/PJ/2026`, `PER-12/PJ/2026`).

---

## Daftar Lengkap 16 MCP Tools & 3 Resources

| Tool | Fungsi Utama |
|---|---|
| `faktur_calculate_ppn` | Hitung DPP, DPP Nilai Lain (`11/12` PMK 131/2024), PPN 12%, & PPnBM |
| `faktur_validate` | Preflight validation batch Faktur Pajak Keluaran tanpa melempar error |
| `faktur_generate_xml` | Generate XML `TaxInvoiceBulk` dari JSON atau CSV `Faktur` + `DetailFaktur` |
| `retur_generate_xml` | Generate XML `InputTaxInvoiceReturn` (Retur Faktur Pajak Masukan) |
| `bupot_unifikasi_generate_xml` | Generate XML `BpuBulk` (e-Bupot Unifikasi PPh 4(2)/15/22/23) |
| `bupot_bpnr_generate_xml` | Generate XML `BpnrBulk` (e-Bupot Non-Residen PPh Pasal 26) |
| `pph21_calculate` | Hitung PPh 21 (`ter_monthly`, `december_reconciliation`, `non_employee`, `daily`) |
| `pph21_bpmp_generate_xml` | Generate XML `MmPayrollBulk` (BPMP Pegawai Tetap bulanan, auto-lookup TER) |
| `pph21_bp21_generate_xml` | Generate XML `Bp21Bulk` (BP21 Bukan Pegawai / Tidak Tetap) |
| `pph21_bpa1_generate_xml` | Generate XML `A1Bulk` (BPA1 Tahunan Pegawai Tetap, 27 elemen terurut) |
| `coretax_xlsx_to_xml` | Konversi workbook Excel DJP (`.xlsx` dalam `base64`) menjadi XML Coretax tervalidasi |
| `coretax_xml_to_xlsx` | Ekspor XML Coretax menjadi workbook Excel (`.xlsx` dalam `base64`) |
| `coretax_parse_and_audit_xml` | Parse aman (guard XXE) & audit kepatuhan terhadap 7 skema XML Coretax |
| `spt_ppn_reconcile` | Rekonsiliasi SPT Masa PPN (PK vs PM vs Retur vs Kompensasi) |
| `coretax_validate_identifier` | Validasi NPWP 16, NITKU 22, Faktur 17 digit, & konversi NPWP 15→16 |
| `coretax_lookup_reference` | Cari referensi DJP v1.6.1, KOP `NN-NNN-NN`, KAP-KJS, & jatuh tempo |

**MCP Resources:**
- `coretax://reference/deadlines`
- `coretax://reference/faktur-rules`
- `coretax://reference/ter-tables`

---

## Contoh Prompt -> Tool Call -> Output XML

Seluruh berkas contoh di folder [`examples/`](examples/) memakai identitas sintetis (`0123456789012345` / `0987654321098765` / `3273010101900001`) sehingga aman diuji langsung tanpa PII wajib pajak asli.

### 1. Prompt Pengguna ke Asisten AI
> "Hitung PPN skema PMK 131/2024 untuk jasa implementasi ERP senilai Rp12.000.000 (kode transaksi `04`, tanggal `2026-04-15`), lalu buatkan XML `TaxInvoiceBulk` siap unggah ke Coretax."

### 2. Tool Calls yang Dipanggil AI

Pertama, hitung angka deterministik dengan `faktur_calculate_ppn`:

```json
{
  "price": 12000000,
  "quantity": 1,
  "regime": "pmk131_non_luxury"
}
```

Hasil: `taxBase: "12000000"`, `otherTaxBase: "11000000"`, `vatRate: "12"`, `vat: "1320000"`, `invoiceTotal: "13320000"`.

Kedua, buat XML dengan `faktur_generate_xml` (menggunakan payload [`examples/faktur-pmk131.json`](examples/faktur-pmk131.json)):

```json
{
  "sellerTin": "0123456789012345",
  "invoices": [
    {
      "date": "2026-04-15",
      "type": "Normal",
      "transactionCode": "04",
      "reference": "INV/2026/04/001",
      "sellerIdTku": "0123456789012345000000",
      "buyerTin": "0987654321098765",
      "buyerIdType": "TIN",
      "buyerCountry": "IDN",
      "buyerName": "PT Nusantara Digital Solusi",
      "buyerAddress": "Jl. Jenderal Sudirman Kav. 10 - Jakarta Pusat",
      "buyerEmail": "finance@nusantaradigital.example",
      "buyerIdTku": "0987654321098765000000",
      "items": [
        {
          "kind": "B",
          "code": "000000",
          "name": "Jasa Implementasi & Konfigurasi ERP",
          "unit": "UM.0030",
          "price": 12000000,
          "quantity": 1,
          "totalDiscount": 0,
          "taxBase": 12000000,
          "otherTaxBase": 11000000,
          "vatRate": 12,
          "vat": 1320000,
          "stlgRate": 0,
          "stlg": 0
        }
      ]
    }
  ]
}
```

### 3. Output XML Deterministik

```xml
<?xml version="1.0" encoding="utf-8" ?>
<TaxInvoiceBulk xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="TaxInvoice.xsd">
	<TIN>0123456789012345</TIN>
	<ListOfTaxInvoice>
		<TaxInvoice>
			<TaxInvoiceDate>2026-04-15</TaxInvoiceDate>
			<TaxInvoiceOpt>Normal</TaxInvoiceOpt>
			<TrxCode>04</TrxCode>
			<AddInfo/>
			<CustomDoc/>
			<CustomDocMonthYear/>
			<RefDesc>INV/2026/04/001</RefDesc>
			<FacilityStamp/>
			<SellerIDTKU>0123456789012345000000</SellerIDTKU>
			<BuyerTin>0987654321098765</BuyerTin>
			<BuyerDocument>TIN</BuyerDocument>
			<BuyerCountry>IDN</BuyerCountry>
			<BuyerDocumentNumber/>
			<BuyerName>PT Nusantara Digital Solusi</BuyerName>
			<BuyerAdress>Jl. Jenderal Sudirman Kav. 10 - Jakarta Pusat</BuyerAdress>
			<BuyerEmail>finance@nusantaradigital.example</BuyerEmail>
			<BuyerIDTKU>0987654321098765000000</BuyerIDTKU>
			<ListOfGoodService>
				<GoodService>
					<Opt>B</Opt>
					<Code>000000</Code>
					<Name>Jasa Implementasi &amp; Konfigurasi ERP</Name>
					<Unit>UM.0030</Unit>
					<Price>12000000</Price>
					<Qty>1</Qty>
					<TotalDiscount>0</TotalDiscount>
					<TaxBase>12000000</TaxBase>
					<OtherTaxBase>11000000</OtherTaxBase>
					<VATRate>12</VATRate>
					<VAT>1320000</VAT>
					<STLGRate>0</STLGRate>
					<STLG>0</STLG>
				</GoodService>
			</ListOfGoodService>
		</TaxInvoice>
	</ListOfTaxInvoice>
</TaxInvoiceBulk>
```

### Berkas Contoh Lainnya di `examples/`
- [`examples/faktur-pmk131.json`](examples/faktur-pmk131.json) — Batch JSON `TaxInvoiceBulk` TrxCode `04` PMK 131/2024 (`12.000.000` → `11.000.000` → PPN `1.320.000`).
- [`examples/faktur-djp.csv`](examples/faktur-djp.csv) & [`examples/detail-faktur-djp.csv`](examples/detail-faktur-djp.csv) — Ekspor CSV templat Excel DJP (`Faktur` 18-kolom dengan header `NPWP Penjual`, baris kosong pemisah, dan sentinel `END`).
- [`examples/bppu-pph23-jasa.xml`](examples/bppu-pph23-jasa.xml) — Contoh `BpuBulk` PPh Pasal 23 kode `24-104-24` (Jasa Software 2%, `<SP2DNumber xsi:nil="true"/>`).
- [`examples/bpnr-pph26-saas.xml`](examples/bpnr-pph26-saas.xml) — Contoh `BpnrBulk` PPh Pasal 26 vendor SaaS Singapura (`SGP`, `COD`, `27-104-01`, tarif P3B 10%).
- [`examples/pph21-bpa1-tahunan.xml`](examples/pph21-bpa1-tahunan.xml) — Contoh `A1Bulk` BPA1 tahunan pegawai tetap `FullYear` dengan 27 elemen terurut (`21-100-01`).

---

## Instalasi & Konfigurasi MCP (Fast-Start)

### Opsi A — Tercepat (<1 detik startup): Clone Lokal atau Release `.tgz`

Direkomendasikan untuk pemakaian harian agar asisten AI terhubung instan tanpa proses build saat startup:

```bash
# Clone & build lokal
git clone https://github.com/ridloabelian/coretax-mcp.git
cd coretax-mcp
npm ci && npm run build

# Atau pasang langsung dari arsip .tgz di GitHub Releases:
# npm install -g ./coretax-mcp-0.2.0.tgz
```

Konfigurasi Claude Desktop (`claude_desktop_config.json`) atau Cursor (`.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "coretax": {
      "command": "node",
      "args": ["/path/to/coretax-mcp/dist/cli.js"]
    }
  }
}
```

Atau daftarkan ke Claude Code / Antigravity CLI:

```bash
claude mcp add coretax -- node /path/to/coretax-mcp/dist/cli.js
```

### Opsi B — Zero-Setup via `npx` (`github:ridloabelian/coretax-mcp`)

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

> **Catatan first-run `npx`:** Saat dijalankan pertama kali dari GitHub, `npm` otomatis menjalankan script `prepare` (`tsup --silent`) untuk mengompilasi TypeScript secara senyap di latar belakang agar stdout JSON-RPC MCP tidak terganggu log build. Pemanggilan berikutnya langsung memakai cache `npx` dengan cepat.

### Opsi C — Streamable HTTP (`--http`) untuk Server Tim / LAN

Jalankan server HTTP stateless dengan Bearer token wajib di lingkungan bersama:

```bash
CORETAX_MCP_TOKEN="rahasia-tim-pajak" node dist/cli.js --http --host 127.0.0.1 --port 3100
```

Endpoint tersedia:
- `POST /mcp` — MCP JSON-RPC 2.0 (stateless Streamable HTTP; kirim header `Authorization: Bearer <token>` bila `CORETAX_MCP_TOKEN` diset)
- `GET /healthz` — Health check JSON

> **Catatan keamanan XLSX & HTTP:** Tool `coretax_xlsx_to_xml` dan `coretax_xml_to_xlsx` menerima serta mengembalikan konten workbook `.xlsx` sebagai string `base64` di memori—server HTTP tidak membaca atau menulis path file arbitrer dari permintaan klien. Untuk akses lintas mesin/LAN, selalu aktifkan `CORETAX_MCP_TOKEN` dan tempatkan server di balik TLS reverse proxy atau tunnel privat (mis. Tailscale).

---

## CLI Quick-Start

```bash
# Audit seluruh contoh XML Coretax bawaan
for f in examples/*.xml; do node dist/cli.js audit "$f"; done

# Audit satu file XML tertentu
node dist/cli.js audit examples/bppu-pph23-jasa.xml

# Konversi templat Excel DJP (.xlsx) menjadi XML Coretax
node dist/cli.js xlsx-to-xml path/to/template-coretax.xlsx output.xml

# Konversi XML Coretax menjadi workbook Excel (.xlsx)
node dist/cli.js xml-to-xlsx examples/bppu-pph23-jasa.xml bppu-export.xlsx

# Lihat ringkasan perintah & opsi CLI lengkap
node dist/cli.js --help
```

---

## English Summary

`coretax-mcp` (`v0.2.0`) is an open-source (MIT), strictly offline, deterministic MCP server (16 tools, 3 resources), CLI, and TypeScript library built for Indonesian VAT-registered businesses (**PKP**) using DJP's **Coretax** system. It handles exact integer/BigInt VAT (PMK 131/2024) and PPh 21 TER / Pasal 17 (PP 58/2023, PMK 168/2023) math, generates and preflight-audits 7 DJP bulk XML schemas (`TaxInvoiceBulk`, `InputTaxInvoiceReturn`, `BpuBulk`, `BpnrBulk`, `MmPayrollBulk`, `Bp21Bulk`, `A1Bulk`), converts `.xlsx` / `.csv` templates bidirectionally with XXE and leading-zero guards, and reconciles monthly VAT returns without ever touching taxpayer credentials or connecting to DJP portals.

---

## Glama MCP Server Listing

`coretax-mcp` is listed on the [Glama MCP Server Directory](https://glama.ai/mcp/servers/ridloabelian/coretax-mcp), where you can:

- Browse the server's 16 tools, 3 resources, and check its quality score before installing.
- Test the server online using [MCP Inspector](https://glama.ai/mcp/inspector).

---

## Kredit & Referensi Terbuka (Acknowledgments)

- Struktur templat resmi & tabel rujukan DJP (`Sample Faktur PK Template v.1.4.xml`, `v.1.6.1.xlsx`, `BPPU`, `BPNR`, `BPMP`, `BP21`, `BPA1`, `Retur`) dari [pajak.go.id](https://www.pajak.go.id/reformdjp/coretax/template-xml-dan-converter-excel-ke-xml).
- Karya dan inisiatif komunitas open-source perpajakan & ERP Indonesia yang memperkaya pemahaman ekosistem skema Coretax dan akuntansi nasional:
  - [`FSA-G/coretax-xml`](https://github.com/FSA-G/coretax-xml)
  - [`Tristan-tech-ai/nadi`](https://github.com/Tristan-tech-ai/nadi)
  - [`IndoERP/ERPForAll`](https://github.com/IndoERP/ERPForAll)
  - [`DirzyAdam/pajakai-copilot`](https://github.com/DirzyAdam/pajakai-copilot)
  - [`artivisi/balaka`](https://github.com/artivisi/balaka)
  - [`odoomates/odooapps`](https://github.com/odoomates/odooapps)
  - [`openaccountants/openaccountants`](https://github.com/openaccountants/openaccountants)
- *Disclaimer:* Proyek independen dan tidak berafiliasi dengan Direktorat Jenderal Pajak (DJP). Selalu tinjau dokumen XML bersama konsultan atau tim pajak berwenang sebelum diunggah ke portal Coretax.
