# Orion Server Panel — Mimari

Orion, tek bir VDS üzerinde çalışan, tek yöneticili bir sunucu ve hosting kontrol panelidir.
Öncelik sırası: **güvenlik → güvenilirlik → performans → kullanım kolaylığı**.

## 1. Bileşenler

```
                Tarayıcı (HTTPS)
                       │
                ┌──────▼──────┐
                │    Nginx    │  panel.example.com  (TLS, HSTS)
                └──┬───────┬──┘
          /api/*   │       │  /*
          ┌────────▼─┐   ┌─▼──────────┐
          │ Orion API│   │ Orion Web  │
          │ NestJS   │   │ Next.js    │
          │ :4000    │   │ :3000      │
          │ (orion)  │   │ (orion)    │
          └──┬────┬──┘   └────────────┘
             │    │ Prisma
             │  ┌─▼────────┐
             │  │ MySQL 8  │  orion_panel veritabanı
             │  └──────────┘
             │ HTTP / Unix socket  (/run/orion/agent.sock, 0660 root:orion)
        ┌────▼──────────────┐
        │ Orion Agent (Go)  │  root olarak çalışır, YALNIZCA allowlist işlemler
        └───────────────────┘
             │ exec (sabit argüman dizisi, shell yok)
     systemctl · nginx -t · certbot · mysql · /proc · dosya sistemi (site kökleri)
```

| Bileşen | Dizin | Çalışan kullanıcı | Görev |
|---|---|---|---|
| **Web** | `apps/web` | `orion` | Next.js App Router arayüzü. Hiçbir sırrı tutmaz, yalnızca `/api` ile konuşur. |
| **API** | `apps/api` | `orion` | Kimlik doğrulama, yetki, iş kuralları, veritabanı, audit log, Agent istemcisi. Root yetkisi yoktur. |
| **Agent** | `agent` | `root` | Ayrıcalıklı işlemleri yapan tek süreç. Yalnızca adı ve şeması tanımlı işlemleri kabul eder. |
| **Kurulum** | `deploy` | — | `install.sh`, `update.sh`, systemd ve nginx şablonları. |

## 2. Güvenlik modeli

### 2.1 API ↔ Agent
- İletişim **Unix domain socket** üzerinden, HTTP/1.1 + JSON (`POST /v1/call`).
- Socket dosyası `root:orion 0660`; yalnızca `orion` grubundaki süreçler bağlanabilir.
- Agent her bağlantıda **SO_PEERCRED** ile karşı tarafın UID'ini okur ve yalnızca yapılandırılmış UID'leri (`orion`) kabul eder.
- Ek olarak her istek `Authorization: Bearer <token>` taşır (token `/etc/orion/agent.token`, `root:orion 0640`). Sabit zamanlı karşılaştırma yapılır.
- İstek gövdesi: `{ "op": "system.metrics", "params": {...} }`. Agent'ta bir **işlem kaydı (registry)** vardır; kayıtlı olmayan `op` reddedilir.
- Her işlemin parametreleri Go struct'ına **katı** biçimde (`DisallowUnknownFields`) decode edilir ve ayrıca doğrulanır (regex/allowlist/uzunluk).
- Komut çalıştırma yalnızca `exec.Command(sabitYol, argümanlar...)` ile yapılır; **asla** `sh -c` kullanılmaz, kullanıcı girdisi komut adına dönüşemez.
- Servis yönetimi yalnızca yapılandırmadaki servis allowlist'iyle sınırlıdır.

### 2.2 Kimlik doğrulama
- Parolalar **Argon2id** ile hash'lenir (m=64MiB, t=3, p=1).
- Oturumlar sunucu tarafında tutulur: tarayıcıya 256-bit rastgele token verilir, veritabanında yalnızca SHA-256 özeti saklanır.
- Çerez: `orion_session`, `HttpOnly`, `SameSite=Strict`, `Secure` (production), `Path=/`.
- **CSRF**: double-submit token. `orion_csrf` çerezi (JS okuyabilir) + `X-CSRF-Token` başlığı; durum değiştiren her istekte sabit zamanlı karşılaştırma. Token oturuma bağlıdır (HMAC).
- **Rate limiting**: genel API limiti + giriş uç noktası için sıkı limit; hesap başına başarısız giriş sayacı ve geçici kilit.
- **Yeniden doğrulama (sudo mode)**: Sunucuyu yeniden başlatma, veritabanı silme gibi kritik işlemler son 5 dakika içinde parola ile yeniden doğrulama ister.
- **IP kısıtlaması**: Ayarlardan izin verilen IP/CIDR listesi tanımlanabilir. Liste boşsa kısıtlama yoktur.
- Oturum süresi: boşta 2 saat, mutlak 24 saat.

### 2.3 Diğer
- `helmet` ile güvenlik başlıkları, Next.js tarafında CSP.
- Prisma parametreli sorgular (SQL Injection), React otomatik kaçışlama (XSS), `dangerouslySetInnerHTML` kullanılmaz.
- Hassas veriler (Git token, DB parolaları) **AES-256-GCM** ile şifrelenir; anahtar `/etc/orion/secret.key`.
- Tüm durum değiştiren işlemler `audit_logs` tablosuna yazılır (kullanıcı, IP, işlem, hedef, sonuç).

### 2.4 Nginx ve SSL işlemleri (Faz 2)
- API agent'a ham yapılandırma göndermez; `SiteSpec` (ad, server_name listesi, kök dizin, document root, ssl/forceHttps/hsts) gönderir. Agent her alanı yeniden doğrular (hostname regex, dizinin `siteRoots` altında olması, sembolik bağlantı ile dışarı kaçış kontrolü).
- Yapılandırma Go `text/template` ile üretilir, atomik yazılır (`*.tmp` + rename), `sites-enabled` altına link verilir, `nginx -t` çalıştırılır; başarısızsa önceki dosya/link geri yüklenir ve hata API'ye döner.
- Agent yalnızca ilk satırında Orion işaretçisi olan dosyaları değiştirir/siler; kurulu diğer siteler etkilenmez.
- SSL: ACME webroot `/var/www/letsencrypt`. Agent ön kontrolde bir doğrulama dosyası yazar, DNS'i (1.1.1.1, 8.8.8.8, sistem çözümleyici) ve HTTP erişimini test eder. Certbot `certonly --webroot --non-interactive` ile, sabit argüman listesiyle çağrılır; kullanıcı girdisi shell'e gitmez.
- Silinen sitelerin dosyaları varsayılan olarak `/var/backups/orion/deleted/<ad>-<zaman>` altına taşınır.

## 3. API standartları
- Önek: `/api/v1`.
- Hata formatı:
  ```json
  { "error": { "code": "VALIDATION_ERROR", "message": "İnsan okunur Türkçe mesaj", "details": [...] }, "requestId": "..." }
  ```
- Doğrulama: Zod şemaları (`ZodValidationPipe`).
- Canlı metrikler: Server-Sent Events (`GET /api/v1/system/metrics/stream`).

## 4. Veri modeli (özet)
`users`, `sessions`, `audit_logs`, `settings`, `domains`, `subdomains`, `websites`,
`applications`, `databases`, `database_users`, `certificates`, `backups`, `deployments`, `jobs`.
Ayrıntı: `apps/api/prisma/schema.prisma`.

## 5. Dosya sistemi düzeni (production)
| Yol | Sahip | Açıklama |
|---|---|---|
| `/opt/orion` | root | Panel kodu (api, web, agent binary) |
| `/etc/orion/` | root:orion 0750 | `api.env`, `agent.yaml`, `agent.token`, `secret.key` |
| `/run/orion/agent.sock` | root:orion 0660 | Agent socket |
| `/var/www/<domain>/` | site kullanıcısı | Site kökleri (`public_html`, `logs`) |
| `/var/backups/orion/` | root 0700 | Yedekler |
| `/var/log/orion/` | orion | Panel logları |

## 6. Fazlar
1. **Altyapı** — mimari, şema, kimlik doğrulama, Agent, dashboard. ✅
2. **Domain / subdomain / Nginx / SSL** ✅
3. Website yayınlama (static, PHP, Node.js, Python, Git).
4. File / Database / Service / Log yöneticileri.
5. Yedekleme, geri yükleme, audit, güvenlik testleri.
6. Kurulum / güncelleme scriptleri, production sertleştirme.
