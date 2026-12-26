# Orion API

Önek `/api/v1`. API yalnızca 127.0.0.1'de dinler; dışarıya panelin Nginx'i üzerinden, aynı alan adından açılır. Arayüzün kullandığı iç API'dir, sürümler arasında değişebilir.

## Genel kurallar

- **Oturum**: `POST /auth/login` `{ "username", "password" }` → `orion_session` (HttpOnly) ve `orion_csrf` çerezleri. Boşta 2 saat, en fazla 24 saat.
- **Durum değiştiren istekler** `X-Orion-Client: web` ve `X-CSRF-Token: <orion_csrf çerezi>` başlıklarını ister.
- **🔒 Yeniden doğrulama**: Son 5 dakikada parola doğrulanmamışsa 403 ve `REAUTH_REQUIRED` döner. `POST /auth/reauth` `{ "password" }` çağırıp isteği yineleyin.
- **Gövde** JSON'dur ve katı doğrulanır; tanınmayan alan 400 döner. Şemalar ilgili controller dosyasının başındadır.
- **Listeler** `{ "items": [...] }` biçimindedir.
- **Hata**: `{ "error": { "code", "message", "details" }, "requestId" }`. `message` kullanıcıya gösterilebilir Türkçe metindir.

| Kod | HTTP |
|---|---|
| `VALIDATION_ERROR` | 400 |
| `UNAUTHORIZED` | 401 |
| `INVALID_CREDENTIALS` | 401 |
| `ACCOUNT_LOCKED` | 423 |
| `REAUTH_REQUIRED` | 403 |
| `CSRF_INVALID` | 403 |
| `FORBIDDEN` | 403 |
| `IP_NOT_ALLOWED` | 403 |
| `NOT_FOUND` | 404 |
| `CONFLICT` | 409 |
| `RATE_LIMITED` | 429 |
| `AGENT_UNAVAILABLE` | 503 |
| `AGENT_ERROR` | 502 |
| `INTERNAL_ERROR` | 500 |

- **Uzun işler**: Yedek alma ve geri yükleme 202 döner; sonuç `GET /backups` içindeki `status` alanından izlenir (`QUEUED`, `RUNNING`, `SUCCEEDED`, `FAILED`). Dağıtımlar `GET /websites/:id/deployments/:depId` ile izlenir.
- **Yükleme** `multipart/form-data`, alan adı `file`.

## Uç noktalar
### audit-logs

İşlem kayıtları. Filtre: tür, sonuç, metin, tarih.

| Yöntem | Yol | |
|---|---|---|
| GET | `/audit-logs` |  |

### auth

Giriş, oturumlar, parola ve yeniden doğrulama.

| Yöntem | Yol | |
|---|---|---|
| POST | `/auth/login` | herkese açık |
| POST | `/auth/logout` |  |
| GET | `/auth/me` |  |
| GET | `/auth/reauth` | 🔒 |
| POST | `/auth/reauth` |  |
| POST | `/auth/password` |  |
| GET | `/auth/sessions` |  |
| DELETE | `/auth/sessions/:id` |  |

### backups

Yedekler. `found/*`: panelin almadığı, sunucuda bulunan yedekler.

| Yöntem | Yol | |
|---|---|---|
| GET | `/backups` |  |
| GET | `/backups/targets` |  |
| GET | `/backups/found` |  |
| POST | `/backups/found/check` |  |
| POST | `/backups/found/restore` | 🔒 |
| POST | `/backups/found/extract` | 🔒 |
| POST | `/backups` |  |
| GET | `/backups/:id/download` | 🔒 |
| POST | `/backups/:id/check` |  |
| POST | `/backups/:id/restore` | 🔒 |
| DELETE | `/backups/:id` | 🔒 |

### dashboard

Özet sayılar.

| Yöntem | Yol | |
|---|---|---|
| GET | `/dashboard/summary` |  |

### databases

MySQL/MariaDB ve PostgreSQL. `engine` = `mysql` (varsayılan) veya `postgres`; GET ve DELETE isteklerinde sorgu, diğerlerinde gövde alanıdır.

| Yöntem | Yol | |
|---|---|---|
| GET | `/databases/engines` |  |
| POST | `/databases/users` |  |
| POST | `/databases/users/delete` | 🔒 |
| POST | `/databases/users/password` | 🔒 |
| POST | `/databases/grants` | 🔒 |
| POST | `/databases/grants/revoke` | 🔒 |
| GET | `/databases` |  |
| POST | `/databases` |  |
| PATCH | `/databases/:name` | 🔒 |
| DELETE | `/databases/:name` | 🔒 |
| GET | `/databases/:name/export` |  |
| POST | `/databases/:name/import` | 🔒 |

### files

Panelden yayınlanan sitenin köküne hapsedilmiş dosya işlemleri (site kullanıcısı yetkisiyle).

| Yöntem | Yol | |
|---|---|---|
| GET | `/files/sites` |  |
| GET | `/files/:kind/:id/list` |  |
| GET | `/files/:kind/:id/read` |  |
| PUT | `/files/:kind/:id/write` |  |
| POST | `/files/:kind/:id/create` |  |
| POST | `/files/:kind/:id/delete` |  |
| POST | `/files/:kind/:id/rename` |  |
| POST | `/files/:kind/:id/zip` |  |
| POST | `/files/:kind/:id/unzip` |  |
| GET | `/files/:kind/:id/download` |  |
| POST | `/files/:kind/:id/upload` |  |

### fs

Sunucu geneli dosya yöneticisi (root yetkisiyle, korunan yollar hariç).

| Yöntem | Yol | |
|---|---|---|
| GET | `/fs/list` |  |
| GET | `/fs/find` |  |
| GET | `/fs/read` |  |
| GET | `/fs/accounts` |  |
| GET | `/fs/trash` |  |
| POST | `/fs/write` | 🔒 |
| POST | `/fs/mkdir` | 🔒 |
| POST | `/fs/delete` | 🔒 |
| POST | `/fs/move` | 🔒 |
| POST | `/fs/copy` | 🔒 |
| POST | `/fs/chmod` | 🔒 |
| POST | `/fs/chown` | 🔒 |
| POST | `/fs/zip` | 🔒 |
| POST | `/fs/unzip` | 🔒 |
| GET | `/fs/download` | 🔒 |
| POST | `/fs/upload` | 🔒 |
| POST | `/fs/trash/restore` | 🔒 |
| POST | `/fs/trash/purge` | 🔒 |

### health

Sağlık kontrolü.

| Yöntem | Yol | |
|---|---|---|
| GET | `/health` | herkese açık |

### hosting

Sunucunun genel adresleri.

| Yöntem | Yol | |
|---|---|---|
| GET | `/hosting/addresses` |  |

### domains

Panelden eklenen alan adları.

| Yöntem | Yol | |
|---|---|---|
| GET | `/domains` |  |
| POST | `/domains` |  |
| GET | `/domains/:id` |  |
| PATCH | `/domains/:id` |  |
| POST | `/domains/:id/enable` |  |
| POST | `/domains/:id/disable` |  |
| POST | `/domains/:id/reapply` |  |
| GET | `/domains/:id/dns` |  |
| POST | `/domains/:id/dns/check` |  |
| DELETE | `/domains/:id` | 🔒 |

### subdomains

Alt alan adları. Oluştururken `domainId` ya da panel dışı üst alan adı için `parent` verilir; `parent` ile oluşturulan kayıt `domains` altında yer alır.

| Yöntem | Yol | |
|---|---|---|
| GET | `/subdomains` |  |
| POST | `/subdomains` |  |
| GET | `/subdomains/:id` |  |
| PATCH | `/subdomains/:id` |  |
| POST | `/subdomains/:id/enable` |  |
| POST | `/subdomains/:id/disable` |  |
| POST | `/subdomains/:id/reapply` |  |
| GET | `/subdomains/:id/dns` |  |
| POST | `/subdomains/:id/dns/check` |  |
| DELETE | `/subdomains/:id` | 🔒 |

### ssl

Panel sitelerinin sertifikaları. `kind` = `domain` veya `subdomain`.

| Yöntem | Yol | |
|---|---|---|
| GET | `/ssl` |  |
| POST | `/ssl/:kind/:id/precheck` |  |
| POST | `/ssl/:kind/:id/issue` |  |
| POST | `/ssl/:kind/:id/renew` |  |
| PUT | `/ssl/:kind/:id/auto-renew` |  |
| DELETE | `/ssl/:kind/:id` | 🔒 |

### hosting/external-sites

Panel dışında kurulmuş siteler.

| Yöntem | Yol | |
|---|---|---|
| GET | `/hosting/external-sites` |  |
| PATCH | `/hosting/external-sites/:hostname` | 🔒 |
| DELETE | `/hosting/external-sites/:hostname` | 🔒 |
| POST | `/hosting/external-sites/:hostname/ssl/precheck` |  |
| POST | `/hosting/external-sites/:hostname/ssl/issue` | 🔒 |
| POST | `/hosting/external-sites/:hostname/ssl/attach` | 🔒 |

### server-config

Nginx dosyaları ve yapılandırma geçmişi.

| Yöntem | Yol | |
|---|---|---|
| GET | `/server-config/nginx` |  |
| GET | `/server-config/nginx/file` |  |
| PUT | `/server-config/nginx/file` | 🔒 |
| POST | `/server-config/nginx` | 🔒 |
| POST | `/server-config/nginx/enable` | 🔒 |
| POST | `/server-config/nginx/delete` | 🔒 |
| GET | `/server-config/snapshots` |  |
| GET | `/server-config/snapshots/:id` | 🔒 |
| POST | `/server-config/snapshots/:id/restore` | 🔒 |

### certificates

Sunucudaki tüm sertifikalar.

| Yöntem | Yol | |
|---|---|---|
| GET | `/certificates` |  |
| POST | `/certificates/renew` | 🔒 |
| POST | `/certificates/delete` | 🔒 |

### logs

Site günlükleri.

| Yöntem | Yol | |
|---|---|---|
| GET | `/logs/sources` |  |
| GET | `/logs/site/:kind/:id/:file` |  |

### settings

Panel ayarları.

| Yöntem | Yol | |
|---|---|---|
| GET | `/settings` |  |
| PUT | `/settings/general` |  |
| PUT | `/settings/ssl` |  |
| PUT | `/settings/backup` |  |
| PUT | `/settings/security/ip-allowlist` | 🔒 |

### system

Sunucu durumu ve servisler.

| Yöntem | Yol | |
|---|---|---|
| GET | `/system/agent` |  |
| GET | `/system/info` |  |
| GET | `/system/metrics` |  |
| GET | `/system/metrics/history` |  |
| GET (SSE) | `/system/metrics/stream` |  |
| GET | `/system/disks` |  |
| GET | `/system/processes` |  |
| GET | `/system/services` |  |
| GET | `/system/services/:name/logs` |  |
| POST | `/system/services/:name/stop` | 🔒 |
| POST | `/system/services/:name/:action` |  |
| POST | `/system/reboot` | 🔒 |

### websites

Panelden yayınlanan siteler ve dağıtımlar.

| Yöntem | Yol | |
|---|---|---|
| GET | `/websites` |  |
| GET | `/websites/candidates` |  |
| POST | `/websites` |  |
| GET | `/websites/:id` |  |
| PATCH | `/websites/:id` |  |
| DELETE | `/websites/:id` | 🔒 |
| GET | `/websites/:id/env` |  |
| PUT | `/websites/:id/env` |  |
| GET | `/websites/:id/deployments` |  |
| GET | `/websites/:id/deployments/:depId` |  |
| POST | `/websites/:id/deploy` |  |
| POST | `/websites/:id/deployments/:depId/cancel` |  |
| GET | `/websites/:id/app` |  |
| POST | `/websites/:id/app/:action` |  |
| GET | `/websites/:id/app/logs` |  |
| POST | `/websites/:id/upload` |  |

### runtimes, applications

Çalışma ortamları ve uygulamalar.

| Yöntem | Yol | |
|---|---|---|
| GET | `/runtimes` |  |
| POST | `/runtimes/node` |  |
| GET | `/runtimes/jobs/:jobId` |  |
| GET | `/applications` |  |

## Örnek

```bash
B=https://panel.ornek.com/api/v1; J=$(mktemp)
curl -s -c $J -H 'X-Orion-Client: web' -H 'Content-Type: application/json' -d '{"username":"admin","password":"…"}' $B/auth/login
T=$(awk '/orion_csrf/ {print $7}' $J)
curl -s -b $J $B/hosting/external-sites
curl -s -b $J -H 'X-Orion-Client: web' -H "X-CSRF-Token: $T" -H 'Content-Type: application/json' \
  -d '{"type":"database","engine":"mysql","name":"magaza"}' $B/backups
rm $J
```
