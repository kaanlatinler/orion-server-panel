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
             │  │ MySQL    │  orion_panel veritabanı
             │  └──────────┘
             │ HTTP / Unix socket  (/run/orion/agent.sock, 0660 root:orion)
        ┌────▼──────────────┐
        │ Orion Agent (Go)  │  root olarak çalışır, YALNIZCA allowlist işlemler
        └───────────────────┘
             │ exec (sabit argüman dizisi, shell yok)
     systemctl · nginx -t · certbot · mysql · psql · /proc · dosya sistemi
```

| Bileşen | Dizin | Çalışan kullanıcı | Görev |
|---|---|---|---|
| **Web** | `apps/web` | `orion` | Next.js App Router arayüzü. Hiçbir sırrı tutmaz, yalnızca `/api` ile konuşur. |
| **API** | `apps/api` | `orion` | Kimlik doğrulama, yetki, iş kuralları, veritabanı, audit log, Agent istemcisi. Root yetkisi yoktur. |
| **Agent** | `agent` | `root` | Ayrıcalıklı işlemleri yapan tek süreç. Yalnızca adı ve şeması tanımlı işlemleri kabul eder. |
| **Kurulum** | `deploy` | — | `install.sh`, `update.sh`, `uninstall.sh`, systemd ve nginx şablonları. |

API ve web portları (4000/3000) varsayılandır; kurulumda doluysa başka port seçilir (`API_PORT` → `/etc/orion/api.env`, `WEB_PORT` → `/etc/orion/install.env`).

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
- Panelin kendi siteleri ilk satırında Orion işaretçisi taşır ve şablondan üretilir. Panel dışı dosyalar asla yeniden üretilmez, yalnızca ilgili satırları düzenlenir (bkz. 2.9).
- SSL: ACME webroot `/var/www/letsencrypt`. Agent ön kontrolde bir doğrulama dosyası yazar, DNS'i (1.1.1.1, 8.8.8.8, sistem çözümleyici) ve HTTP erişimini test eder. Certbot `certonly --webroot --non-interactive` ile, sabit argüman listesiyle çağrılır; kullanıcı girdisi shell'e gitmez.
- Silinen sitelerin dosyaları varsayılan olarak `/var/backups/orion/deleted/<ad>-<zaman>` altına taşınır.

### 2.5 Web siteleri ve uygulamalar (Faz 3)
- **Site kullanıcısı**: Her site için `useradd --system` ile `os-<sha256(adres)[:12]>` kullanıcısı oluşturulur. Site kökü `root:<site> 0750`, `logs` aynı; `.home` ve `tmp` site kullanıcısına 0700; diğer her şey site kullanıcısına aittir. `www-data` site grubuna eklenir ve yalnızca okuyabilir.
- **Kullanıcı adına çalıştırma**: Agent kurulum/derleme komutlarını `execx.RunAs` ile çalıştırır: uid/gid düşürülür (uid 0 reddedilir), shell yok, ayrı süreç grubu, zaman aşımında tüm grup öldürülür, ortam değişkenleri sıfırdan kurulur.
- **Dosya yükleme**: API multer ile dosyayı `UPLOAD_DIR` altına rastgele adla yazar. Agent dosyayı root olarak açar ve tanıtıcıyı (fd), site kullanıcısıyla çalışan yardımcı sürece (`orion-agent __orion_extract`) devreder. Açma işlemi site kullanıcısı yetkisiyle yapılır; `..`, mutlak yol ve symlink içeren girdiler reddedilir, 4 GB / 200.000 dosya sınırı vardır.
- **PHP-FPM**: `/etc/php/X.Y/fpm/pool.d/orion-<adres>.conf` (0600) şablondan üretilir, `php-fpmX.Y -t` ile test edilir, başarısızsa eski dosya geri yüklenir.
- **systemd**: `/etc/systemd/system/orion-app-<adres>.service`; `User=` site kullanıcısı, `NoNewPrivileges`, `ProtectSystem=full`, `ProtectHome` (site kökleri `/home` altında olamaz), `PrivateTmp`, kernel/cgroup koruması, `RestrictSUIDSGID`. Ortam değişkenleri `/etc/orion/apps/<servis>.env` (0600) dosyasından okunur. Çalıştırılabilir dosya yalnızca seçilen çalışma ortamının `bin` dizini, `node_modules/.bin`, `venv/bin` veya uygulama dizini içinden çözülür.
- **Arka plan işleri**: Dağıtım ve Node.js kurulumu agent içinde iş olarak çalışır (`job.status` ile ofsetli günlük okuma, `job.cancel`). API her 1,5 sn'de devam eden dağıtımları sorgular ve günlüğü veritabanına ekler.
- **Git token'ı**: `GIT_CONFIG_*` ortam değişkenleriyle `http.extraHeader` olarak verilir; komut satırına, depo adresine ve `.git/config`'e yazılmaz.

### 2.6 Yönetim araçları (Faz 4)
- **Dosya yöneticisi**: Agent her istek için `orion-agent __orion_fs <kök>` yardımcısını site kullanıcısıyla başlatır; istek stdin'den JSON olarak gelir. Yardımcı Go 1.24 `os.OpenRoot` ile site köküne hapsedilir: `..`, mutlak yol ve kök dışına çıkan sembolik bağlantılar çekirdek düzeyinde reddedilir. Yazmalar geçici dosya + `renameat2` ile atomiktir. İndirme, agent'ın açtığı ve API kullanıcısına ait geçici dosyaya fd 3 üzerinden yazılır; API dosyayı akıtıp siler.
- **MySQL**: Agent `mysql` istemcisini root olarak (auth_socket veya `mysqlDefaultsFile`) çalıştırır; SQL stdin'den verilir, shell yoktur. Tanımlayıcılar regex ile doğrulanır, parolalar `NO_BACKSLASH_ESCAPES` altında tırnaklanır. Sistem veritabanları/kullanıcıları ve yapılandırmadaki korumalı adlar değiştirilemez. İçe aktarma, yalnızca hedef veritabanında yetkili geçici bir `orion_tmp_*` kullanıcısıyla yapılır ve sonra silinir; böylece SQL dosyası kullanıcı oluşturamaz veya başka veritabanına yazamaz. Dosya görünüm veya tetikleyici içeriyorsa hesap silinmez, kilitlenir (bunların sahibi odur). Dökümdeki başka kullanıcılara ait `DEFINER` ve `OWNER TO` satırları akışta ayıklanır (`sqlfilter.go`).
- **Servisler**: `service.action` yalnızca allowlist'teki servislerde `start|stop|restart|reload` kabul eder. `criticalServices` durdurulamaz. Nginx (`nginx -t`), SSH (`sshd -t`) ve PHP-FPM (`php-fpmX.Y -t`) yeniden başlatılmadan önce test edilir; başarısızsa işlem yapılmaz. Panelin kendi servisleri `--no-block` ile yeniden başlatılır.
- **Loglar**: Site logları agent tarafından sabit bir yoldan (`<kök>/logs/{access,error,php-error}.log`) `O_NOFOLLOW` ile okunur; istemci dosya yolu gönderemez, yalnızca anahtar seçer. Geçmiş okumada en fazla son 16 MB taranır; canlı takip `offset` + `inode` ile yalnızca yeni baytları alır, dosya döndürülürse baştan okur. systemd günlükleri `journalctl -o json` ile okunur; arama ve seviye filtresi agent içinde düz metin olarak uygulanır (kullanıcı girdisi desen olarak verilmez), canlı takip journal cursor'u ile yapılır.

### 2.7 Yedekleme (Faz 5)
- Yedek dosyası adı yalnızca yedek kimliğinden türetilir (`<BackupDir>/<cuid>.tar.gz|.sql.gz`); API ve agent kimliği regex ile doğrular, istemci yol gönderemez. Dizin root'a ait ve 0700, dosyalar 0600.
- Yedek önce `.part` olarak yazılır, SHA-256 hesaplanıp kalıcı ada taşınır. Disk alanı yetersizse yedek başlamaz.
- Geri yüklemede SHA-256 panel veritabanındaki değerle karşılaştırılır. Site arşivi aynı dosya sistemindeki root'a özel `.orion-restore-<id>` dizinine `--no-same-owner` ile açılır, sahiplik site kullanıcısına verilir, mevcut `logs` taşınır ve `rename` ile yer değiştirilir. Herhangi bir adım başarısız olursa mevcut site dizinine dokunulmaz.
- Veritabanı dökümü panelin kendi ürettiği ve doğrulanmış dosya olduğu için DEFINER'ları korumak amacıyla root ile yalnızca hedef veritabanı seçili olarak içe aktarılır. Kullanıcı yüklediği `.sql` dosyaları (Faz 4) ise geçici, kısıtlı kullanıcıyla çalışır.
- İndirme: agent `GET /v1/backups/{kind}/{id}` uç noktasından aynı peer + token doğrulamasıyla akış olarak sunar; API dosyayı diske kopyalamadan tarayıcıya aktarır.
- API işleri tek kuyrukta sırayla çalıştırır; panel yeniden başlarsa yarıda kalan işler "başarısız" olarak işaretlenir.

### 2.8 Kurulum ve güncelleme (Faz 6)
- `install.sh` ve `update.sh` ortak fonksiyonları `deploy/lib/common.sh`'den alır. Her sürüm `/opt/orion/releases/<zaman>` altında derlenir; `/opt/orion/current` sembolik bağlantısı atomik (`ln -sfn` + `mv -T`) olarak değiştirilir. systemd birimleri ve `orion-admin` her zaman `current` üzerinden çalışır.
- Geçişten önce panel veritabanı `mysqldump` ile yedeklenir. Yeni sürüm 90 sn içinde sağlıklı değilse (agent soketi + `/api/v1/health` + `/login`) önceki sürüme, migration uygulanmışsa yedeğe dönülür.
- Panel Nginx yapılandırması yalnızca Orion işaretini taşıyorsa yeniden yazılır; her değişiklik `nginx -t` ile test edilir, başarısızsa önceki dosya geri konur. Alan adı modunda sertifika alınana kadar mevcut yapılandırmaya dokunulmaz, ACME için geçici ayrı bir HTTP bloğu eklenir.
- UFW yalnızca açıkça istenirse etkinleştirilir; etkinleştirmeden önce `sshd -T` ve mevcut SSH bağlantısından okunan portlara izin verilir.
- `orion-doctor` kurulumu değiştirmeden servis, soket izinleri, API/DB, HTTPS, sertifika süresi, dosya izinleri ve disk doluluğunu kontrol eder.

### 2.9 Mevcut kaynakların yönetimi
- **Kaynak doğrulama sunucudur**: Panel dışı siteler, sertifikalar, veritabanları ve bulunan yedekler panel veritabanına kopyalanmaz; her istekte sunucudan okunur. Elle yapılan değişiklikler bu yüzden hemen görünür.
- **Nginx** (`nginxconf.go`, `external.go`, `nginxedit.go`, `sslext.go`): Dosyalar konum bilgisi korunarak ayrıştırılır, `include` izlenir. Düzenleme yalnızca hedef yönergenin bayt aralığını değiştirir. Akış: yedek (`confbackup.go`) → atomik yazma → `nginx -t` → reload; test başarısızsa bütün dosyalar geri konur. Editörden yazmada istemcinin gördüğü SHA-256 değişmişse kayıt reddedilir.
- **SSL**: ACME konumu 80 portundaki bloğa eklenir. Blok `return 301` ile yönlendiriyorsa Let's Encrypt yönlendirmeyi izlediği için konum 443 bloğuna eklenir.
- **Yapılandırma geçmişi**: `/var/backups/orion/config/<id>` altında içerik, sahip ve izinlerle saklanır.
- **Dosya yöneticisi** (`rootfs_linux.go`): Yollar `openat2` ile dosya tanıtıcısına çözülür, işlemler o tanıtıcı üzerinden yapılır; denetimle işlem arasında bağlantı değiştirilerek kaçılamaz. `guard.go` korunan yolları ve gizli içeriği tanımlar. Silme varsayılan olarak çöp kutusuna taşır.
- **PostgreSQL** (`postgres.go`): `postgres` sistem kullanıcısıyla soket üzerinden. İçe aktarma `nobody` kullanıcısı ve geçici bir rolle, tek işlemde (transaction). Geri yükleme önce yan bir veritabanına yapılır, başarılıysa adlar değiştirilir.
- **Bulunan yedekler** (`backupext.go`): Bilinen dizinler sınırlı derinlikte taranır. Geri yüklemeden önce arşiv baştan sona okunur; mutlak yol ve `..` içeren arşivler reddedilir.

## 3. API standartları
- Önek: `/api/v1`.
- Hata formatı:
  ```json
  { "error": { "code": "VALIDATION_ERROR", "message": "İnsan okunur Türkçe mesaj", "details": [...] }, "requestId": "..." }
  ```
- Doğrulama: `parseBody(şema, girdi)` ile Zod şemaları (`strict`).
- Uç nokta listesi: [API.md](API.md).
- Canlı metrikler: Server-Sent Events (`GET /api/v1/system/metrics/stream`).

## 4. Veri modeli (özet)
`users`, `sessions`, `audit_logs`, `settings`, `domains`, `subdomains`, `websites`, `applications`,
`git_sources`, `deployments`, `certificates`, `backups`, `restores`. `managed_databases`, `database_users` ve
`database_grants` yalnızca panelden oluşturulanların kaydıdır; listeler veritabanı sunucusundan okunur.
Ayrıntı: `apps/api/prisma/schema.prisma`.

## 5. Dosya sistemi düzeni (production)
| Yol | Sahip | Açıklama |
|---|---|---|
| `/opt/orion/current` → `releases/<zaman>` | root | Çalışan panel sürümü (api, web standalone, agent binary); son 3 sürüm saklanır |
| `/opt/orion/toolchain` | root | Sistemde uygun sürüm yoksa kurulan Node.js / Go |
| `/etc/orion/` | root:orion 0750 | `api.env` (0640), `agent.json` (0600), `agent.token` (0640), `install.env`, `tls/` |
| `/run/orion/agent.sock` | root:orion 0660 | Agent socket |
| `/var/www/<domain>/` | root:site 0750 | Site kökleri (`public_html` / `app`, `logs`, `.home`, `tmp`, `venv`) |
| `/var/lib/orion/uploads` | orion 0700 | Geçici yükleme dosyaları |
| `/opt/orion/runtimes` | root 0755 | Panelden kurulan Node.js sürümleri |
| `/etc/orion/apps/` | root 0700 | Uygulama ortam değişkeni dosyaları (0600) |
| `/var/backups/orion/` | root 0700 | Site/veritabanı yedekleri (`backups/`) ve güncelleme öncesi panel DB yedekleri |
| `/var/log/orion/` | root:orion 0750 | Kurulum/güncelleme günlükleri |

Panel farklı yollara elle kurulduysa `agent.json` içinde `installDir`, `configDir`, `dataDir` ve `panelServices`
(ör. `["orion-panel-agent","orion-panel-api","orion-panel-web"]`) belirtilir; dosya yöneticisi ve servis korumaları
bu değerleri izler. `install.sh`, `update.sh` ve `uninstall.sh` yalnızca yukarıdaki standart düzeni yönetir.
