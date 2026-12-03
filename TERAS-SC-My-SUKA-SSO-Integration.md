# TERAS-SC — Instruksi Integrasi My-SUKA SSO v1.1.0

> **Service ID:** `terassc`  
> **Base path:** `/terassc`  
> **Callback:** `https://mysuka.web.id/terassc/sso-callback`  
> **Dashboard:** `https://mysuka.web.id/terassc/dashboard`  
> **Stack yang diketahui:** React 18/Tailwind, Express 4, MongoDB 7.  
> **Kondisi integrasi sebelumnya:** login lokal MongoDB masih ada; SSO My-SUKA belum selesai diimplementasikan.

## 0. Tujuan migrasi

TERAS-SC perlu mengadopsi My-SUKA sebagai IdP bagi pengguna utama, tanpa menghapus data dan mekanisme operasional TERAS-SC. Karena login lokal MongoDB sudah ada, lakukan migrasi bertahap dan tentukan dengan jelas jenis akun yang masih boleh login lokal.

Jangan membiarkan login lokal menjadi jalur bypass bagi mahasiswa/dosen/staf setelah kebijakan SSO diberlakukan. Akun admin/petugas lokal boleh dipertahankan hanya sesuai keputusan pemilik layanan, dengan `auth_source=local` dan kebijakan yang eksplisit.

## 1. Area implementasi khusus

Audit:
- Express 4 routes, auth middleware, callback/error handling.
- MongoDB user schema/collections, unique indexes, password hashes, role fields.
- Session/JWT strategy dan cookie settings.
- React Router/base path `/terassc`, refresh/deep link, asset/API path.
- Role admin/petugas/peserta dan relasi data operasional.
- Deployment Vercel path rewrites dan origin `terassc.vercel.app`.

Jangan menganggap aplikasi otomatis bisa diakses di path `/terassc` hanya karena base path dicantumkan. Verifikasi Vercel rewrites/proxy dan backend routing untuk callback, static assets, API, serta dashboard.

## 2. Pemetaan MongoDB

Gunakan document user existing jika aman untuk diperluas:
- simpan `mysukaUserId` dengan unique index (partial/sparse sesuai model);
- simpan `authSource` di server-side user/session record;
- pertahankan `_id` MongoDB sebagai ID lokal;
- jangan menyamakan `mysukaUserId` dengan MongoDB `_id`.

Jika model user terlalu kompleks, buat collection mapping terpisah yang memiliki `localUserId` (referensi ke `_id` user lokal) dan unique `mysukaUserId`. Jangan membuat collection mapping yang tidak terhubung dengan akun lokal.

JIT provisioning harus atomic/upsert dengan unique index. Email/NIM hanya atribut pencocokan pendukung, bukan identifier utama. Jangan auto-link akun lama berdasarkan email tanpa verifikasi. Pertahankan password hash untuk akun lokal yang memang diizinkan; jangan simpan password My-SUKA.

## 3. Tahapan migrasi login lokal

1. Inventarisasi akun dan role existing; kategorikan pengguna utama versus admin/petugas operasional.
2. Tambahkan mapping `mysukaUserId` dan konteks `authSource` melalui migrasi yang dapat di-rollback.
3. Implementasikan callback dan SSO backend.
4. Uji akun My-SUKA dengan data staging.
5. Tentukan akun lama mana yang dapat dipetakan aman; sisanya perlu rekonsiliasi admin.
6. Batasi login password lokal hanya untuk kategori operasional yang disetujui.
7. Setelah penerimaan, nonaktifkan registrasi/login lokal untuk pengguna utama.
8. Jangan menghapus akun atau data lama selama migrasi.

## 4. Routing dan UI

- Callback: `/terassc/sso-callback`.
- Dashboard SSO: `/terassc/dashboard`.
- Pastikan React Router dan Express mengerti base path `/terassc`.
- Untuk `auth_source=mysuka`, tombol **Kembali ke My-SUKA** menuju portal dashboard tanpa logout.
- Untuk `auth_source=local`, tombol **Logout/Keluar** tetap menjalankan logout lokal.
- Sesi lokal petugas/admin tidak boleh diubah menjadi sesi My-SUKA otomatis.

## 5. Logout dan session store

Sediakan endpoint back-channel pada Express backend; verifikasi event signed dengan audience `terassc`, issuer, expiry, type, dan `jti`; revoke sesi SSO terkait `sub`/`sid`. Gunakan session store yang memungkinkan pencarian dan pencabutan sesi per subject/session. Jika saat ini memakai stateless JWT lokal, tambahkan revoke/session-version mechanism agar logout global benar-benar efektif.

Implementasikan pemeriksaan status pusat maksimal 1–5 menit atau pada operasi sensitif. Aktivitas bermakna di UI/API memperbarui idle timer pusat secara terautentikasi; polling/cron tidak.


## 1. Tujuan dan batas perubahan

Implementasikan integrasi sesuai **My-SUKA SSO Contract v1.1.0**. My-SUKA adalah satu-satunya Identity Provider untuk akun pengguna utama (mahasiswa, dosen, dan staf). Microapp tetap menjadi pemilik database, data bisnis, role operasional, permission, dan sesi lokalnya.

**Jangan mengganti atau menghapus fitur bisnis yang sudah berjalan hanya demi integrasi SSO.** Pertahankan schema, relasi, data existing, alur operasional, dan integrasi eksternal. Lakukan migrasi aditif dan kompatibel sejauh mungkin.

## 2. Identitas dan konfigurasi SSO

Daftarkan service berikut di My-SUKA:

- `client_id`: `terassc`
- `issuer`: `https://mysuka.web.id`
- `JWKS`: `https://mysuka.web.id/.well-known/jwks.json`
- `callback`: `https://mysuka.web.id/terassc/sso-callback`
- Dashboard setelah callback: `/terassc/dashboard`
- Back-channel logout: endpoint backend yang ditetapkan dan didaftarkan saat integrasi.

Environment variable konseptual (nama boleh disesuaikan dengan stack):

```dotenv
MYSUKA_ISSUER=https://mysuka.web.id
MYSUKA_CLIENT_ID=terassc
MYSUKA_CLIENT_SECRET=<secret-unik-layanan>
MYSUKA_CALLBACK_URL=https://mysuka.web.id/terassc/sso-callback
MYSUKA_JWKS_URL=https://mysuka.web.id/.well-known/jwks.json
MYSUKA_DASHBOARD_URL=/terassc/dashboard
```

Secret harus unik untuk layanan ini, disimpan hanya di backend/server secret store, tidak boleh berada di frontend, Git, image publik, atau log. Jangan gunakan secret milik microapp lain.

## 3. Alur login yang wajib

1. Pengguna memilih layanan dari `https://mysuka.web.id/dashboard`.
2. Microapp memulai Authorization Code + PKCE (S256), membuat `state` acak, `code_verifier`, dan `code_challenge`.
3. Simpan transaksi sementara di server/cache dengan ikatan ke browser dan expiry pendek.
4. Arahkan browser ke launch My-SUKA untuk service ID terdaftar.
5. My-SUKA mengautentikasi pengguna dan mengembalikan browser ke callback dengan `code` dan `state`.
6. Backend memvalidasi `state`, lalu menukar code ke `POST /api/sso/exchange` melalui HTTPS server-to-server.
7. Kirim `grant_type=authorization_code`, client ID/secret, code, redirect URI exact-match, dan original `code_verifier`.
8. Verifikasi handoff JWT RS256 dengan JWKS: `iss`, `aud`, `sub`, `iat`, `exp`, `jti`, `typ=mysuka_sso`, `service_id`, dan `profile.status=active`.
9. Terapkan deduplikasi/replay protection `jti`; jangan menerima token yang salah audience/issuer/service.
10. Temukan atau buat akun lokal secara JIT berdasarkan `sub`; tentukan role lokal menggunakan aturan aplikasi.
11. Buat sesi lokal server-side dan tandai `auth_source=mysuka`.
12. Redirect ke `/terassc/dashboard`, bersihkan query `code` dari URL.

Authorization code maksimal 30 detik dan sekali pakai. Handoff JWT maksimal 60 detik dan hanya untuk proses callback; bukan sesi permanen, bukan token Firebase/Supabase, dan tidak boleh disimpan sebagai kredensial jangka panjang.

## 4. Pemetaan identitas lokal: bukan kewajiban membuat tabel baru

Setiap akun yang berasal dari My-SUKA wajib memiliki pemetaan unik ke `sub` (UUID `users.id` My-SUKA). **Nama tabel tidak diwajibkan.**

Pilih salah satu:
- Tambahkan `mysuka_user_id` unik dan nullable pada tabel `users` yang sudah ada (nullable untuk akun lokal), serta `auth_source` bila sesuai.
- Gunakan tabel relasi khusus jika tabel `users` tidak cocok diubah. Jika memakai tabel `service_users`, hubungkan ke akun lokal dengan `user_id` foreign key dan beri unique constraint pada `mysuka_user_id`.

Jangan membuat tabel `service_users` kedua yang tidak terhubung ke akun lokal. Jangan menganggap `service_users.id` otomatis adalah ID row `users` kecuali memang desainnya demikian dan didokumentasikan.

Ketentuan:
- `sub` adalah kunci pemetaan; jangan gunakan email/NIM/NIP sebagai identifier pengganti.
- Satu `mysuka_user_id` hanya boleh terhubung ke satu akun utama pada microapp.
- Jangan menyimpan password My-SUKA.
- Jangan auto-link akun existing hanya karena email/NIM cocok. Buat proses rekonsiliasi aman dan audit-able; konflik/multi-match harus ditolak untuk ditinjau admin.
- Role global My-SUKA bukan role lokal. Role petugas/admin/reviewer/permission tetap dikelola aplikasi.
- Jangan menghapus akun existing atau merusak foreign key/data bisnis.

## 5. Sesi, profil, dan tombol dashboard

Sesi lokal dibuat oleh backend microapp. Cookie produksi harus `HttpOnly`, `Secure`, dan `SameSite` yang sesuai; sesi harus memiliki expiry, rotasi, dan revoke. Simpan `auth_source` pada sesi server-side, bukan dari query string/localStorage/frontend.

Untuk sesi `auth_source=mysuka`:
- Tampilkan profil yang relevan dari My-SUKA (nama, foto, NIM/NIP bila diperlukan) dan role lokal.
- Tombol utama di dashboard wajib **Kembali ke My-SUKA**.
- Tombol mengarah ke `https://mysuka.web.id/dashboard`.
- Tombol ini hanya navigasi: tidak memanggil logout, tidak menghapus cookie portal, tidak mencabut sesi lokal microapp, dan tidak mengakhiri sesi layanan.
- Default callback harus menuju `/terassc/dashboard`.

Untuk sesi `auth_source=local`:
- Tombol **Logout/Keluar** tetap ada untuk akun operasional yang memang diizinkan login lokal.
- Logout lokal hanya mencabut sesi lokal ini, bukan sesi My-SUKA atau layanan lain.
- Login lokal tidak boleh menjadi jalan alternatif bagi mahasiswa/dosen/staf untuk melewati IdP.

Backend yang menentukan `auth_source`; frontend tidak boleh mengubahnya.

## 6. Global logout dan idle timeout

Logout pengguna utama dilakukan dari `https://mysuka.web.id/dashboard`. My-SUKA mengakhiri sesi pusat dan mengirim back-channel logout ke microapp. Microapp wajib menyediakan endpoint server-to-server untuk menerima event logout, memverifikasi signature, `iss`, `aud`, `exp`, `typ`, `jti`, dan memproses event secara idempotent. Cabut sesi SSO yang sesuai (`sub` dan sebaiknya `sid` bila tersedia).

Jangan mengandalkan back-channel saja. Microapp juga harus memvalidasi status sesi pusat pada interval maksimal 1–5 menit atau pada operasi sensitif, sesuai mekanisme yang disepakati. Jika sesi pusat tidak aktif/kedaluwarsa, tolak akses dan cabut sesi lokal SSO.

Kebijakan awal:
- Idle timeout: 30 menit tanpa aktivitas manusia yang bermakna.
- Peringatan: 2 menit sebelum berakhir.
- Absolute lifetime: 8 jam.
- Aktivitas bermakna dari microapp harus memperbarui aktivitas pusat melalui mekanisme backend terautentikasi.
- Polling, heartbeat otomatis, telemetry, background refresh, dan request sistem tidak boleh memperpanjang idle timer.
- Sesi lokal petugas/admin tidak otomatis mengikuti idle timeout My-SUKA; gunakan kebijakan lokal.

Jangan menganggap menghapus cookie portal otomatis menghapus cookie sesi microapp. Jangan menganggap navigasi **Kembali ke My-SUKA** sebagai logout.

## 7. Keamanan dan privasi

- HTTPS wajib.
- Exact-match callback allowlist; tidak menerima redirect arbitrer/open redirect.
- `state` terikat transaksi, sekali pakai, dan diverifikasi.
- PKCE S256 wajib.
- Client secret hanya backend.
- JWT RS256 wajib diverifikasi; refresh JWKS bila `kid` tidak ditemukan.
- Jangan log code, token, secret, password, atau data sensitif.
- Rate limit endpoint login/callback/exchange/logout dan endpoint sensitif.
- Lindungi endpoint berbasis cookie dari CSRF.
- CORS allowlist, bukan wildcard dengan credentials.
- Minimalkan atribut profil yang disimpan.
- Sinkronkan waktu server.
- Path `/service` pada satu origin bukan security boundary. Cookie Path bukan isolasi JavaScript. Evaluasi origin/subdomain, CSP, storage, service worker, CORS, dan logging sesuai sensitivitas data.

## 8. Pekerjaan implementasi

Sebelum coding:
1. Audit alur login existing, tabel user, session store, routing/base path, middleware auth, dan role.
2. Identifikasi akun pengguna utama versus akun operasional lokal.
3. Catat semua endpoint, route, middleware, migrasi, dan komponen UI yang akan disentuh.
4. Buat migration plan aditif dan strategi rollback.
5. Jangan mengubah data bisnis atau fitur yang tidak terkait.

Saat coding:
1. Implementasikan SSO callback/exchange di backend.
2. Implementasikan verifikasi JWT dan JIT mapping.
3. Implementasikan local session dan `auth_source`.
4. Implementasikan route dashboard serta tombol kembali/logout sesuai sumber autentikasi.
5. Implementasikan back-channel logout, session status validation, dan aktivitas idle terautentikasi.
6. Tambahkan audit log aman dan test.
7. Perbarui dokumentasi konfigurasi dan deployment.

## 9. Acceptance checklist

- [ ] Pengguna utama tidak bisa membuat akun/password lokal di microapp.
- [ ] Login My-SUKA yang valid menghasilkan sesi lokal microapp.
- [ ] Login pertama membuat mapping satu kali; login berikutnya memakai akun lokal yang sama.
- [ ] Mapping memakai `sub`, bukan email/NIM/NIP.
- [ ] Tidak ada password My-SUKA disimpan di microapp.
- [ ] `state`, PKCE, exact callback, RS256, `iss`, `aud`, `exp`, `typ`, `service_id`, dan `jti` diuji.
- [ ] Callback sukses berakhir di `/terassc/dashboard`.
- [ ] Dashboard sesi SSO menampilkan profil dan tombol **Kembali ke My-SUKA**.
- [ ] Tombol kembali menuju `/dashboard` dan sesi tetap aktif.
- [ ] Akun lokal petugas/admin tetap bisa logout lokal sesuai kebijakan.
- [ ] Global logout dari portal mencabut sesi SSO microapp.
- [ ] Idle timeout 30 menit, warning 2 menit, absolute lifetime 8 jam diuji.
- [ ] Aktivitas pengguna di microapp memperbarui idle pusat; polling tidak.
- [ ] Sesi lokal tidak bisa dipakai setelah status pusat revoked/expired.
- [ ] Data existing, role lokal, relasi, dan fitur bisnis tetap berfungsi.
- [ ] Tidak ada secret/token di frontend, Git, atau log.
- [ ] Dokumentasi deployment, env, migration, rollback, dan hasil test diperbarui.

## 10. Output yang harus diserahkan developer

1. Ringkasan audit implementasi existing.
2. Daftar file yang diubah dan alasan perubahan.
3. Migration database dan rollback plan.
4. Environment variable baru (tanpa nilai secret).
5. Endpoint callback, back-channel logout, dan session validation.
6. Test unit/integration/e2e untuk acceptance checklist.
7. Instruksi deployment dan verifikasi.
8. Daftar gap yang belum selesai; jangan menyatakan SSO/global logout siap jika back-channel atau session validation belum bekerja end-to-end.


## 11. Skenario uji TERAS-SC khusus

- [ ] Pengguna utama tidak dapat mendaftar atau login password lokal setelah cutover.
- [ ] Admin/petugas lokal yang disetujui masih dapat login lokal.
- [ ] MongoDB unique index mencegah duplikasi mapping.
- [ ] Akun lama yang ambiguous tidak otomatis digabung.
- [ ] Vercel/reverse proxy menangani callback dan dashboard pada `/terassc`.
- [ ] Logout global mencabut sesi SSO; logout lokal hanya mengakhiri sesi lokal.
