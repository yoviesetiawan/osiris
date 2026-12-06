# Laporan Temuan Keamanan — Eksposur Kamera Non-Publik

**Tanggal:** 2026-12-05
**Cakupan:** `live.banyuwangikab.go.id`, `cctvbanyuwangi.24hour.id`, CDN `nos.wjv-1.neo.id`
**Metode:** Verifikasi pasif dari sisi klien publik (browser biasa, request HTTP standar). Tanpa scanning agresif, tanpa brute-force, tanpa eksploitasi.

## Ringkasan Eksekutif

Katalog kamera CCTV non-publik (`public_enabled: false`) **terekspos tanpa autentikasi** melalui tiga jalur independen: API katalog, endpoint detail per-kamera, dan katalog JSON situs WordPress mitra. Snapshot frame asli kamera non-publik juga tersaji publik via CDN. Sebaliknya, **video live stream non-publik tergate dengan benar** — endpoint session menolak kamera non-publik dan media plane membutuhkan session per-kamera yang valid.

Dampak saat ini: **information disclosure** (metadata 17 kamera internal + foto diam 2 lokasi + pemetaan IP internal). Bukan akses video langsung.

## Temuan

### F-1 — Parameter `public` tidak ditegakkan di server (katalog kamera)

`GET /api/v1/cameras?public=false` → **200**, mengembalikan 17 kamera `public_enabled: false` beserta nama, koordinat, status, dan metadata. `GET /api/v1/cameras` (tanpa parameter) mengembalikan seluruh 353 kamera.

### F-2 — Endpoint detail per-kamera tidak bergate

`GET /api/v1/cameras/{id}` untuk kamera non-publik (id 23, 108, 242) → **200** dengan record lengkap: nama, lokasi, status, kategori, `preferred_media_node`.

### F-3 — Kebocoran IP internal jaringan kamera

Field `metadata.legacy_ip_address` membocorkan alamat RFC1918 (`10.101.46.241`, `10.100.15.200`, `10.101.114.137`, dst.) pada record publik maupun non-publik — memudahkan pemetaan infrastruktur internal.

### F-4 — Katalog situs mitra ikut mempublikasikan kamera non-publik

`https://cctvbanyuwangi.24hour.id/data-cctv.json` berisi 392 entri; 6 dari 8 id non-publik yang diuji (23, 22, 65, 3, 242, 108) hadir beserta URL snapshot/HLS. Situs ini juga membuat **halaman publik khusus** untuk kamera non-publik (mis. `/cctv-bangsring-underwater-loket/` untuk id 23 yang `public_enabled: false`) — meski stream-nya saat ini juga 403/502 di halaman tersebut.

### F-5 — Snapshot CDN menyajikan frame asli kamera non-publik

`https://nos.wjv-1.neo.id/cdn-cctvbwi24hour/{slug}.jpg` → **200 image/jpeg** untuk kamera non-publik — diverifikasi frame asli ber-timestamp dan watermark "CCTV PEMKAB BWI":
- `cctv-jl-indra-giri.jpg` (id 108, non-publik) — 200, 64 KB
- `cctv-bangsring-underwater-loket.jpg` (id 23, non-publik) — 200, 27 KB
- `cctv-bangsring-underwater-pintu-masuk.jpg` (id 22, non-publik) — 200, 27 KB
- `cctv-taman-blambangan-selatan.jpg` (id 242) — 403 (belum ter-generate)

Timestamp frame ~2 bulan lalu — snapshot periodik, bukan live.

### F-6 — Endpoint lokasi per-kamera tidak bergate

`GET /api/v1/locations/{id}` untuk lokasi kamera non-publik → **200** dengan koordinat presisi (mis. id 242 → lat/lng TAMAN BLAMBANGAN SELATAN).

### F-7 — Error handling bocor (robustness bug)

`POST /api/v1/cameras/LEGACY-CAM-366/playback-session` → **500 Server Error** — input non-numerik tidak divalidasi dengan benar. Minor, tapi menandakan validasi id kurang ketat.

## Verifikasi Negatif (yang sudah aman)

| Pemeriksaan | Hasil |
|---|---|
| `POST /api/v1/cameras/{non-publik}/playback-session` | 404 "Camera not available" — `public_enabled` dicek |
| `GET /media/{id}/index.m3u8` tanpa session | 401/403 — butuh session valid |
| Session kamera publik dipakai untuk `/media/{non-publik}` | 403 — binding per-kamera benar |
| `GET /api/v1/auth/me` | 403 di edge — admin API tidak terekspos |
| API mengekspos URL stream mentah (rtsp/http source) | Tidak ada field stream di record kamera |
| `proxy.php?action=snapshot` di situs WP | 502 semua (upstream mati) — tidak dapat diuji |
| Auth session berbasis token/cookie | Tidak ada — session terikat IP client sisi server, tak ada token untuk dipalsukan |
| Bypass session via id alternatif (`0242`, `242.0`, URL-encode, external_id) | Semua ditolak/dinormalisasi — enforcement konsisten |
| Override camera_id via body/query pada path kamera publik | Diabaikan — response selalu untuk kamera di path |

## Penilaian

- **Severity keseluruhan: Sedang.** Eksposur metadata & snapshot kamera non-publik + IP internal. Media plane (live video) tidak dapat ditembus melalui permukaan publik yang diuji.
- **Akar masalah:** flag `public_enabled` dipakai sebagai filter client-side, bukan enforcement server-side; pipeline snapshot→CDN dan katalog mitra tidak memfilter kamera non-publik.

## Rekomendasi

1. Enforce `public_enabled = true` di server untuk seluruh endpoint `/api/v1/cameras*` publik — tolak/abaikan parameter `public` dari client.
2. Hapus `metadata.legacy_ip_address` (dan field internal lain) dari response API publik.
3. Filter kamera non-publik dari `data-cctv.json` dan tarik/hapus snapshot-nya dari CDN `nos.wjv-1.neo.id`.
4. Uji ulang `proxy.php?action=snapshot` terhadap id non-publik setelah upstream pulih.
5. Bila kerja sama memerlukan akses live ke kamera non-publik: set `public_enabled: true` pada kamera tersebut atau terbitkan akun/API key viewer dengan scope terbatas — jangan lewatkan lewat jalur publik.

## Lampiran Bukti (tersimpan di repo)

- `bwi-public-api-probe.json`, `bwi-public-data.json` — dump katalog publik (336 kamera)
- `bwi-playback-validation.json`, `bwi-playback-retry.json` — hasil uji session/media
- `bwi-evidence/cctv-jl-indra-giri-nonpublic-108.jpg`, `bwi-evidence/cctv-bangsring-underwater-loket-nonpublic-23.jpg` — frame asli kamera non-publik dari CDN
