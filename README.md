# Orion Server Panel

Kişisel VDS yönetim ve hosting kontrol paneli. Tek yönetici, tek sunucu; öncelik güvenlik ve güvenilirlik.

| Katman | Teknoloji | Dizin |
|---|---|---|
| Arayüz | Next.js 15 (App Router), TypeScript, Tailwind CSS 4, shadcn/ui yapısı, Recharts, React Hook Form, Zod | `apps/web` |
| API | NestJS 11, Prisma 6, MySQL 8, Zod | `apps/api` |
| Server Agent | Go 1.24, Unix socket, gopsutil | `agent` |
| Kurulum | systemd, Nginx şablonları | `deploy` |

Mimari ve güvenlik modeli: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## Durum

| Faz | Kapsam | Durum |
|---|---|---|
| 1 | Mimari, veritabanı şeması, kimlik doğrulama, Server Agent, dashboard | ✅ Tamamlandı |
| 2 | Domain, subdomain, Nginx, SSL | ✅ Tamamlandı |
| 3 | Static / PHP / Node.js / Python / Git yayınlama | ✅ Tamamlandı |
| 4 | Dosya, veritabanı, servis ve log yöneticileri | ✅ Tamamlandı |
| 5 | Yedekleme, geri yükleme, güvenlik testleri | ✅ Tamamlandı |
| 6 | `install.sh`, `update.sh`, production sertleştirme | ⏳ |

## Faz 1'de çalışanlar

- **Giriş**: Argon2id parola, sunucu taraflı oturum (HttpOnly + SameSite=Strict), CSRF token, IP başına giriş limiti, 5 hatalı denemede 15 dk hesap kilidi.
- **Kritik işlemlerde yeniden doğrulama**: Sunucuyu yeniden başlatma ve IP listesi değişikliği son 5 dakikada parola ister.
- **Dashboard**: Agent'tan gerçek sunucu verisi (IP, hostname, OS, kernel, CPU, RAM, disk, uptime, saat), SSE ile ~2 sn'de bir canlı CPU/RAM/disk/ağ, son 30 dk grafik, veritabanından özet sayılar, hızlı işlemler.
- **Sunucu**: Çekirdek bazında CPU, disk bölümleri, disk G/Ç, çalışan süreçler.
- **Servisler**: nginx, mysql, php-fpm, ssh, ufw, docker vb. systemd durumu (yönetim Faz 4'te eklendi).
- **Loglar**: Panel işlem kayıtları (audit log), filtreleme ve sayfalama.
- **Ayarlar**: Parola değiştirme, aktif oturumlar, IP erişim listesi (kendini kilitleme korumalı), panel varsayılanları.
- Henüz hazır olmayan modüller sahte veri göstermez; hangi fazda geleceğini belirten bir ekran gösterir.

## Faz 2'de çalışanlar

- **Alan adı ekleme**: `/var/www/<alan-adı>/public_html` dizini ve yer tutucu sayfa oluşturulur, Nginx sanal sunucusu `orion-<alan-adı>.conf` olarak yazılır, `nginx -t` ile test edilir ve reload edilir. Test başarısız olursa önceki yapılandırma geri yüklenir ve kayıt değişmez.
- **Alt alan adı**: Ayrı dizin, ayrı Nginx dosyası, ayrı SSL. Ana alan adına bağlı alt alan adları varken ana alan adı silinemez.
- **Site işlemleri**: Devre dışı bırakma (ziyaretçiye 503, dosyalar korunur), aktif etme, document root değiştirme (yalnızca site kökü altında), www adresini açıp kapama, yapılandırmayı yeniden uygulama, silme (varsayılan olarak dosyalar `/var/backups/orion/deleted` altına arşivlenir; silme yazılı onay ve parola ister).
- **DNS**: Panel DNS kaydı değiştirmez. Gerekli A/AAAA kayıtlarını gösterir ve “Kontrol et” ile kayıtların bu sunucuyu gösterip göstermediğini ve HTTP doğrulamasının sunucuya ulaşıp ulaşmadığını denetler. NAT arkasındaki sunucular için genel IP Ayarlar > Genel’den girilebilir.
- **SSL (Let's Encrypt)**: Oluşturmadan önce DNS + HTTP-01 ön kontrolü; certbot `certonly --webroot`; başarılıysa HTTPS bloğu eklenir ve HTTP → HTTPS yönlendirmesi açılır. Yenileme, silme, otomatik yenileme (6 saatte bir kontrol, bitişe 30 gün kala yenileme), HSTS, test (staging) modu. Certbot hataları Türkçe ve anlaşılır mesaja çevrilir.
- Agent yalnızca doğrulanmış yapılandırılmış veri alır (alan adı, dizin, seçenekler); Nginx dosyasını kendi şablonundan üretir. Orion'a ait olmayan Nginx dosyalarına dokunmaz.

## Geliştirme ortamı

Gereksinimler: Node.js ≥ 22, Go ≥ 1.24, MySQL 8.

```bash
npm install

# 1) Veritabanı
mysql -uroot -e "CREATE DATABASE orion_panel; CREATE USER 'orion'@'localhost' IDENTIFIED BY 'gizli'; GRANT ALL ON orion_panel.* TO 'orion'@'localhost'; GRANT CREATE, DROP, ALTER, REFERENCES, INDEX ON *.* TO 'orion'@'localhost';"
cp apps/api/.env.example apps/api/.env      # DATABASE_URL, APP_SECRET (openssl rand -hex 32), AGENT_* değerlerini doldurun
cd apps/api && npx prisma migrate deploy && npx prisma generate && cd ../..

# 2) Agent (geliştirme modu: ayrıcalıklı işlemler kapalı)
cd agent
# Linux / WSL / macOS:
ORION_AGENT_DEV=1 ORION_AGENT_LISTEN=unix:///tmp/orion-agent.sock ORION_AGENT_TOKEN=<32+ karakter> go run ./cmd/orion-agent
# Windows (PowerShell) — Unix socket yerine yalnızca 127.0.0.1 TCP:
#   $env:ORION_AGENT_DEV="1"; $env:ORION_AGENT_LISTEN="tcp://127.0.0.1:7070"; $env:ORION_AGENT_TOKEN="<32+ karakter>"; go run ./cmd/orion-agent
#   ve apps/api/.env içinde AGENT_URL=http://127.0.0.1:7070
cd ..

# 3) İlk yönetici
npm run build -w apps/api && npm run admin:create -w apps/api

# 4) Çalıştır (iki terminal)
npm run dev:api
npm run dev:web     # http://localhost:3000
```

## Testler

```bash
cd agent && go test ./...                 # agent: allowlist, katı parametre çözümleme, token, servis ayrıştırma
cd apps/api && npm test                   # API birim testleri
cd apps/api && npm run test:e2e           # + gerçek MySQL ile kimlik doğrulama/CSRF/reauth/IP testleri
npm run typecheck && npm run build        # tüm proje
```

## Faz 3'te çalışanlar

- **Web sitesi yayınlama sihirbazı**: Bir alan adı veya alt alan adı seçilir, tür (Static, PHP, Node.js, Python) ve kaynak (dosya yükleme veya Git) belirlenir. Oluşturma sırasında herhangi bir adım başarısız olursa her şey geri alınır ve adres önceki static sayfayla yayında kalır.
- **Site kullanıcısı izolasyonu**: Her site kendi Linux kullanıcısıyla (`os-<özet>`) çalışır. Dosyalar bu kullanıcıya aittir; Nginx (`www-data`) yalnızca okuyabilir. PHP-FPM havuzu ve uygulama servisleri bu kullanıcıyla çalışır, siteler birbirinin dosyalarını okuyamaz.
- **Static**: Dosya ve ZIP yükleme (otomatik açma, tek üst klasörü atlama, zip-slip ve symlink koruması), SPA modu, isteğe bağlı Node.js ile derleme (`npm run build`).
- **PHP**: Sunucuda kurulu PHP-FPM sürümleri arasından seçim, site başına ayrı havuz (`open_basedir`, tehlikeli fonksiyonlar kapalı, memory/upload/süre ayarları), Laravel (document root `…/public`), dağıtımda `composer install`.
- **Node.js**: systemd servisi (`orion-app-<adres>`), otomatik port (3001–3999), `$PORT` ortam değişkeni, çökmede yeniden başlatma, açılışta otomatik başlatma, başlat/durdur/yeniden başlat, journald logları, Nginx reverse proxy (WebSocket destekli). Node.js sürümleri panelden kurulabilir (nodejs.org, SHA-256 doğrulamalı).
- **Python**: Sistemdeki Python 3 sürümleri, site başına virtualenv, `requirements.txt` kurulumu, systemd servisi, reverse proxy.
- **Git ile yayınlama**: HTTPS depo, dal, isteğe bağlı kullanıcı/token (AES-256-GCM ile şifreli; adrese, `.git/config`'e ve loglara yazılmaz). Dağıt: çekme, bağımlılık kurulumu, derleme komutları, yeniden başlatma; canlı dağıtım günlüğü, geçmiş ve iptal. `.git` dizini web'den erişilemez.
- **Ortam değişkenleri**: Şifreli saklanır; uygulamaya systemd env dosyası (0600), PHP'ye havuz `env[]` olarak verilir.
- **Komut güvenliği**: Başlatma ve derleme komutları shell'e verilmez; argümanlara bölünür, `&&`, `|`, `;`, `>`, `` ` ``, `$(` reddedilir, site kullanıcısıyla ve zaman aşımıyla çalışır.
- PM2 yerine systemd kullanılır: süreçler root'a ihtiyaç duymadan site kullanıcısıyla çalışır ve sunucu açılışında başlar.

### Faz 3 için sunucu gereksinimleri

```bash
sudo apt install php8.3-fpm php8.3-mysql php8.3-mbstring php8.3-xml php8.3-curl php8.3-zip composer   # PHP siteleri
sudo apt install python3-venv                                                                          # Python uygulamaları
sudo install -d -o orion -g orion -m 0700 /var/lib/orion/uploads                                      # dosya yükleme dizini
```

Node.js uygulamaları için sistemde Node.js varsa o kullanılır; farklı bir sürüm Uygulamalar sayfasından kurulabilir.

### Mevcut bir kurulumu Faz 3'e güncelleme

`update.sh` Faz 6'da gelecek. O zamana kadar sunucuda (kod `/opt/orion` altındaysa):

```bash
cd /opt/orion                      # yeni kodu buraya alın (git pull veya kopyalama)
npm ci
cd apps/api && npx prisma migrate deploy && npm run build && cd ../..
cd apps/web && npx next build && cd ../..
cd agent && go build -o bin/orion-agent ./cmd/orion-agent && cd ..
sudo install -d -o orion -g orion -m 0700 /var/lib/orion/uploads
sudo systemctl restart orion-agent orion-api orion-web
```

Agent yapılandırmasındaki yeni alanların (`uploadDir`, `runtimesDir`, `appEnvDir`, …) varsayılanları vardır; `deploy/agent.json.example` örnektir. Büyük ZIP yüklemeleri için panelin Nginx yapılandırmasında `client_max_body_size 1100m;` olmalıdır (`deploy/nginx/orion-panel.conf`). Faz 2'de oluşturulan siteler ilk değişiklikte site kullanıcısına taşınır.

## Faz 4'te çalışanlar

- **Dosya Yöneticisi** (`/files`): listeleme, klasör/dosya oluşturma, kod düzenleyici (2 MB'a kadar), yeniden adlandırma, silme, yükleme (ZIP'i otomatik açma seçeneğiyle), indirme (klasörler ZIP olarak), ZIP oluşturma/açma, izin ve sahip görüntüleme. Tüm işlemler site kullanıcısıyla ve site köküne hapsedilmiş olarak yapılır; `logs/` ve site kökü salt okunurdur.
- **Veritabanları** (`/databases`): MySQL veritabanı ve kullanıcı oluşturma/silme, tam veya salt okunur yetki verme/geri alma, parola değiştirme, boyut ve tablo sayısı, `.sql` içe aktarma ve dışa aktarma. Panel yalnızca kendi oluşturduğu veya "Panele bağla" ile sahiplendiği veritabanlarını değiştirir; sistem veritabanları ve `root` korunur.
- **Servisler** (`/services`): başlat, durdur, yeniden başlat, yeniden yükle ve servis günlüğü. `ssh`, `nginx`, `mysql`, `orion-api`, `orion-web` panelden durdurulamaz (yalnızca yeniden başlatılabilir). Nginx, SSH ve PHP-FPM yeniden başlatılmadan önce yapılandırması test edilir. Durdurma işlemi parola doğrulaması ister.
- **Loglar** (`/logs`): site başına Nginx erişim/hata logu, PHP hata logu, uygulama günlüğü (journal), servis günlükleri ve işlem kayıtları (audit). Canlı takip, arama, seviye filtresi ve tarih aralığı. Yalnızca panelin yönettiği sitelerin sabit log dosyaları ve izin verilen servisler okunabilir.

### Mevcut bir kurulumu Faz 4'e güncelleme

Faz 3 güncelleme adımlarının aynısı (yeni migration yok). Veritabanı yönetimi için agent'ın MySQL'e root olarak bağlanabilmesi gerekir: Ubuntu'da `root@localhost` varsayılan olarak `auth_socket` kullandığından ek ayar gerekmez. Root parolalıysa, içinde `[client]` `user=root` `password=...` olan 0600 bir dosya oluşturup agent yapılandırmasında `"mysqlDefaultsFile": "/etc/orion/mysql-root.cnf"` olarak verin. Panelin kendi veritabanı (`orion_panel`) ve kullanıcısı (`orion`) varsayılan olarak korunur; farklı adlar kullandıysanız `mysqlProtectedDatabases` / `mysqlProtectedUsers` alanlarını güncelleyin.

İleride phpMyAdmin veya Adminer eklenmek istenirse, ayrı bir PHP-FPM havuzu ve yalnızca panel alan adından erişilen bir Nginx konumu olarak kurulup panelin oturumuyla korunacak şekilde tasarlandı (Faz 6 sonrası).

## Faz 5'te çalışanlar

- **Yedekler** (`/backups`): site dosyası (logs ve tmp hariç, `.tar.gz`) ve veritabanı (`mysqldump`, `.sql.gz`) yedekleri; listeleme, indirme, geri yükleme ve silme. Yedekler arka planda sırayla alınır, başarısız olanlar hata mesajıyla listelenir.
- **Geri yükleme**: Önce hedefin mevcut hâlinin yedeği otomatik alınır; bu yedek alınamazsa geri yükleme yapılmaz. Yedeğin SHA-256 değeri doğrulanır. Site dosyaları ayrı bir dizine açılıp tek adımda yer değiştirilir (loglar korunur); veritabanı aynı karakter setiyle yeniden oluşturulur, kullanıcı yetkileri korunur. Geri yükleme ve silme parola doğrulaması ister.
- **Saklama ve otomatik yedek** (Ayarlar > Yedekleme): her site/veritabanı için son N yedek tutulur; isteğe bağlı günlük otomatik yedek (seçilen saatte).
- **İşlem kayıtları**: tür, sonuç, metin ve tarih aralığına göre filtreleme ve kayıt ayrıntısı.
- **Güvenlik testleri**: `apps/api/test/security.e2e.spec.ts` ve agent Go testleri; ayrıntılar `docs/SECURITY.md`.

Yedekler sunucuda `/var/backups/orion/backups` (root, 0700) altında tutulur. Bu dizin aynı diskte olduğu için disk arızasına karşı koruma sağlamaz; yedekleri düzenli olarak indirin. S3 uyumlu harici depolama için mimari hazır (agent yalnızca kimlikle dosya açar), Faz 6 sonrası eklenecek.

### Mevcut bir kurulumu Faz 5'e güncelleme

Faz 3 güncelleme adımları geçerlidir; bu fazda yeni bir migration (`phase5_backups`) var, `npx prisma migrate deploy` adımını atlamayın. Agent yedek dizinini ilk yedekte kendisi oluşturur.

## Production kurulumu

Tek komutluk `install.sh` ve `update.sh` Faz 6'da hazırlanacak. `deploy/` altındaki systemd ve Nginx dosyaları bu scriptlerin şablonlarıdır.
