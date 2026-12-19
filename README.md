# Orion Server Panel

Kişisel VDS yönetim ve hosting kontrol paneli. Tek yönetici, tek sunucu; öncelik güvenlik ve güvenilirlik.

| Katman | Teknoloji | Dizin |
|---|---|---|
| Arayüz | Next.js 15 (App Router), TypeScript, Tailwind CSS 4, shadcn/ui yapısı, Recharts, React Hook Form, Zod | `apps/web` |
| API | NestJS 11, Prisma 6, MySQL 8, Zod | `apps/api` |
| Server Agent | Go 1.24, Unix socket, gopsutil | `agent` |
| Kurulum | `install.sh`, `update.sh`, systemd ve Nginx şablonları, `orion-doctor` | kök dizin, `deploy` |

Mimari ve güvenlik modeli: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## Durum

| Faz | Kapsam | Durum |
|---|---|---|
| 1 | Mimari, veritabanı şeması, kimlik doğrulama, Server Agent, dashboard | ✅ Tamamlandı |
| 2 | Domain, subdomain, Nginx, SSL | ✅ Tamamlandı |
| 3 | Static / PHP / Node.js / Python / Git yayınlama | ✅ Tamamlandı |
| 4 | Dosya, veritabanı, servis ve log yöneticileri | ✅ Tamamlandı |
| 5 | Yedekleme, geri yükleme, güvenlik testleri | ✅ Tamamlandı |
| 6 | `install.sh`, `update.sh`, sağlık kontrolü, production testleri | ✅ Tamamlandı |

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

Agent yapılandırmasındaki yeni alanların (`uploadDir`, `runtimesDir`, `appEnvDir`, …) varsayılanları vardır; `deploy/agent.json.example` örnektir. Faz 2'de oluşturulan siteler ilk değişiklikte site kullanıcısına taşınır.

## Faz 4'te çalışanlar

- **Dosya Yöneticisi** (`/files`): listeleme, klasör/dosya oluşturma, kod düzenleyici (2 MB'a kadar), yeniden adlandırma, silme, yükleme (ZIP'i otomatik açma seçeneğiyle), indirme (klasörler ZIP olarak), ZIP oluşturma/açma, izin ve sahip görüntüleme. Tüm işlemler site kullanıcısıyla ve site köküne hapsedilmiş olarak yapılır; `logs/` ve site kökü salt okunurdur.
- **Veritabanları** (`/databases`): MySQL veritabanı ve kullanıcı oluşturma/silme, tam veya salt okunur yetki verme/geri alma, parola değiştirme, boyut ve tablo sayısı, `.sql` içe aktarma ve dışa aktarma. Panel yalnızca kendi oluşturduğu veya "Panele bağla" ile sahiplendiği veritabanlarını değiştirir; sistem veritabanları ve `root` korunur.
- **Servisler** (`/services`): başlat, durdur, yeniden başlat, yeniden yükle ve servis günlüğü. `ssh`, `nginx`, `mysql`, `orion-api`, `orion-web` panelden durdurulamaz (yalnızca yeniden başlatılabilir). Nginx, SSH ve PHP-FPM yeniden başlatılmadan önce yapılandırması test edilir. Durdurma işlemi parola doğrulaması ister.
- **Loglar** (`/logs`): site başına Nginx erişim/hata logu, PHP hata logu, uygulama günlüğü (journal), servis günlükleri ve işlem kayıtları (audit). Canlı takip, arama, seviye filtresi ve tarih aralığı. Yalnızca panelin yönettiği sitelerin sabit log dosyaları ve izin verilen servisler okunabilir.

### MySQL root erişimi

Veritabanı yönetimi için agent'ın MySQL'e root olarak bağlanabilmesi gerekir: Ubuntu'da `root@localhost` varsayılan olarak `auth_socket` kullandığından ek ayar gerekmez. Root parolalıysa, içinde `[client]` `user=root` `password=...` olan 0600 bir dosya oluşturup agent yapılandırmasında `"mysqlDefaultsFile": "/etc/orion/mysql-root.cnf"` olarak verin. Panelin kendi veritabanı ve MySQL kullanıcısı korunur: `install.sh` bunları `DATABASE_URL`'den okuyup `mysqlProtectedDatabases` / `mysqlProtectedUsers` listelerine her çalıştırmada ekler. Root parolalıysa kurulumu `--mysql-defaults /etc/orion/mysql-root.cnf` ile çalıştırmanız yeterlidir.

İleride phpMyAdmin veya Adminer eklenmek istenirse, ayrı bir PHP-FPM havuzu ve yalnızca panel alan adından erişilen bir Nginx konumu olarak kurulup panelin oturumuyla korunacak şekilde tasarlandı (ilk sürüm sonrası).

## Faz 5'te çalışanlar

- **Yedekler** (`/backups`): site dosyası (logs ve tmp hariç, `.tar.gz`) ve veritabanı (`mysqldump`, `.sql.gz`) yedekleri; listeleme, indirme, geri yükleme ve silme. Yedekler arka planda sırayla alınır, başarısız olanlar hata mesajıyla listelenir.
- **Geri yükleme**: Önce hedefin mevcut hâlinin yedeği otomatik alınır; bu yedek alınamazsa geri yükleme yapılmaz. Yedeğin SHA-256 değeri doğrulanır. Site dosyaları ayrı bir dizine açılıp tek adımda yer değiştirilir (loglar korunur); veritabanı aynı karakter setiyle yeniden oluşturulur, kullanıcı yetkileri korunur. Geri yükleme ve silme parola doğrulaması ister.
- **Saklama ve otomatik yedek** (Ayarlar > Yedekleme): her site/veritabanı için son N yedek tutulur; isteğe bağlı günlük otomatik yedek (seçilen saatte).
- **İşlem kayıtları**: tür, sonuç, metin ve tarih aralığına göre filtreleme ve kayıt ayrıntısı.
- **Güvenlik testleri**: `apps/api/test/security.e2e.spec.ts` ve agent Go testleri; ayrıntılar `docs/SECURITY.md`.

Yedekler sunucuda `/var/backups/orion/backups` (root, 0700) altında tutulur. Bu dizin aynı diskte olduğu için disk arızasına karşı koruma sağlamaz; yedekleri düzenli olarak indirin. S3 uyumlu harici depolama için mimari hazır (agent yalnızca kimlikle dosya açar), ilk sürüm sonrası eklenecek.


## Production kurulumu

### Gereksinimler

- Ubuntu Server 22.04 veya 24.04 (x86_64 / arm64), root yetkisi
- En az 1 GB RAM (derleme için 2 GB önerilir), `/opt` altında 3 GB boş alan
- İnternet erişimi (apt, npm; sistemde uygun sürüm yoksa nodejs.org ve go.dev)

### Kurulum

Kodu sunucuya alıp kurulum scriptini çalıştırın:

```bash
git clone <depo-adresi> ~/orion-server-panel     # veya dosyaları kopyalayın
cd ~/orion-server-panel
sudo bash install.sh                              # https://SUNUCU_IP:8443, kendinden imzalı sertifika
# ya da alan adıyla (A kaydı bu sunucuyu göstermeli):
sudo bash install.sh --domain panel.ornek.com --email siz@ornek.com
```

| Seçenek | Açıklama |
|---|---|
| `--domain ALAN_ADI` | Panel bu alan adında, Let's Encrypt sertifikasıyla 443'ten yayınlanır. Sertifika alınamazsa kurulum durmaz, panel IP:port adresinde açılır. |
| `--email E_POSTA` | Let's Encrypt bildirim adresi |
| `--port PORT` | Alan adı yoksa HTTPS portu (varsayılan 8443) |
| `--ip-only` | Kayıtlı panel alan adını bırakıp IP:port adresine döner |
| `--admin-user AD` | İlk yönetici kullanıcı adı (varsayılan `admin`) |
| `--enable-firewall` | UFW kapalıysa önce SSH portlarına, sonra 80/443/panel portuna izin verip etkinleştirir |
| `--non-interactive` | Soru sormaz; ilk yönetici parolası üretilir, terminale bir kez yazılır (terminal yoksa `/etc/orion/initial-admin-password`, 0600) |
| `--mysql-defaults DOSYA` | MySQL root parolalıysa `[client]` user/password içeren dosya |

Script sırasıyla: işletim sistemini ve paketleri kontrol eder; Node.js (≥ 20.11) ve Go'yu (≥ 1.24) doğrular, yoksa resmi sürümü SHA-256 doğrulamasıyla `/opt/orion/toolchain` altına kurar; `orion` sistem kullanıcısını, dizinleri ve gizli anahtarları oluşturur; `orion_panel` veritabanını ve ona özel MySQL kullanıcısını hazırlar; agent, API ve web arayüzünü production modunda derler; migration'ları uygular; systemd servislerini kurar ve sağlıklı başladıklarını bekler; panelin Nginx yapılandırmasını oluşturup `nginx -t` ile test eder; UFW'yi kontrol eder; ilk yönetici hesabını oluşturur; sonunda `orion-doctor` ile sağlık kontrolü yapıp raporu `/etc/orion/install-report.txt` dosyasına yazar.

Script **tekrar çalıştırılabilir**: mevcut `api.env`, `agent.json`, `APP_SECRET`, veritabanı ve panel adresi korunur. Mevcut web sitelerine, Orion'un oluşturmadığı Nginx dosyalarına ve systemd birimlerine dokunmaz (Orion adını taşıyan ama Orion'un oluşturmadığı bir birim bulursa `/etc/orion/backup/` altına yedekler). UFW kapalıysa, `--enable-firewall` verilmedikçe açılmaz; açılırken SSH portu (`sshd -T` ve mevcut SSH bağlantısından okunur) her zaman önce izinli yapılır.

### Güncelleme

```bash
cd ~/orion-server-panel && git pull
sudo bash update.sh
```

Yeni sürüm `/opt/orion/releases/<zaman>` altında derlenir; bu sırada çalışan panel etkilenmez. Ardından panel veritabanı yedeklenir (`/var/backups/orion/panel-*.sql.gz`), migration'lar uygulanır ve `/opt/orion/current` bağlantısı yeni sürüme çevrilir. Servisler 90 saniye içinde sağlıklı yanıt vermezse önceki sürüme ve (migration uygulandıysa) güncelleme öncesi veritabanı yedeğine otomatik dönülür. Son 3 sürüm saklanır.

```bash
sudo bash update.sh --rollback    # bir önceki sürüme dön (veritabanına dokunmaz)
sudo orion-doctor                 # servis, soket, HTTPS, sertifika, izin ve disk kontrolü
sudo orion-admin --reset          # yönetici parolasını sıfırla
```

### Dizinler

| Yol | İçerik |
|---|---|
| `/opt/orion/current` → `releases/<zaman>` | Çalışan sürüm (root sahipli, salt okunur) |
| `/etc/orion/api.env`, `agent.json`, `agent.token` | Ayarlar ve gizli anahtarlar (`api.env` ve token `root:orion 0640`, `agent.json` `root 0600`) |
| `/etc/orion/install.env` | Panel alan adı / portu (yeniden kurulumda kullanılır) |
| `/run/orion/agent.sock` | Agent soketi (`root:orion 0660`) |
| `/var/lib/orion` | Yüklemeler, Node.js sürümleri |
| `/var/backups/orion` | Panel DB yedekleri ve site/veritabanı yedekleri (root 0700) |
| `/var/log/orion` | Kurulum ve güncelleme günlükleri |

Servisler: `orion-agent` (root, yalnızca allowlist işlemleri), `orion-api` (`orion` kullanıcısı, 127.0.0.1:4000), `orion-web` (`orion` kullanıcısı, 127.0.0.1:3000). Dışarıya yalnızca Nginx açılır.

### Önceki elle kurulumdan geçiş

Faz 1-5 döneminde `/opt/orion` altına elle (README adımlarıyla) kurulmuş bir panel varsa `install.sh` bunu algılar: eski dizini `/opt/orion.legacy-<zaman>` olarak saklar, `/etc/orion/api.env` ve `/etc/orion/agent.json` dosyalarını (dolayısıyla `DATABASE_URL`, `APP_SECRET` ve tüm panel verisini) olduğu gibi kullanır ve servis birimlerini yeni düzene göre yeniden yazar. Panel başka bir yoldan, PM2 ile ya da farklı portlarda çalıştırılıyorsa önce o süreçleri durdurun (`sudo ss -ltnp | grep -E ':3000|:4000'`), aksi hâlde yeni servisler port çakışması yüzünden başlamaz ve kurulum hata verir; süreçleri durdurup scripti yeniden çalıştırmanız yeterlidir.
