# Orion Server Panel

Tek bir Ubuntu sunucuyu (VDS) tek web arayüzünden yöneten, bağımsız kurulabilen açık kaynak kontrol paneli. Sunucuda panelden **önce** kurulmuş siteleri, veritabanlarını ve yedekleri kendiliğinden bulur; bunları yeniden oluşturmadan, yerinde düzenler. Docker gerektirmez.

| Katman | Teknoloji | Dizin |
|---|---|---|
| Arayüz | Next.js 15, TypeScript, Tailwind CSS 4 | `apps/web` |
| API | NestJS 11, Prisma 6, MySQL 8 / MariaDB, Zod | `apps/api` |
| Server Agent | Go 1.24, Unix socket | `agent` |
| Kurulum | `install.sh`, `update.sh`, `uninstall.sh`, systemd ve Nginx şablonları | kök dizin, `deploy` |

Belgeler: [Mimari](docs/ARCHITECTURE.md) · [API](docs/API.md) · [Güvenlik](docs/SECURITY.md) · [Katkı](CONTRIBUTING.md) · [Yapay zekâ ajanları için rehber](AGENTS.md)

## Hızlı başlangıç

```bash
git clone https://github.com/kaanlatinler/orion-server-panel.git ~/orion-server-panel
cd ~/orion-server-panel
sudo bash install.sh --domain panel.ornek.com --email siz@ornek.com
```

Alan adınız yoksa `sudo bash install.sh` yeterlidir; panel `https://SUNUCU_IP:8443` adresinde açılır. Ayrıntılar: [Production kurulumu](#production-kurulumu).

## Özellikler

**Web siteleri ve alan adları**
- Nginx yapılandırmasını tarar; mevcut alan adlarını ve alt alan adlarını kök dizin, Nginx dosyası, arka uç portu/servisi ve SSL durumuyla listeler.
- Mevcut sitelerde dizin ve ek adresler değiştirilir, SSL alınır, site yayından kaldırılıp geri alınır. Yalnızca ilgili satırlar düzenlenir; yorumlar ve diğer siteler olduğu gibi kalır.
- Yeni alan adı ve alt alan adı ekleme (panel dışında kurulmuş bir alan adının altına da). Static, PHP, Node.js ve Python siteleri dosya yükleyerek veya Git ile yayınlama.
- Nginx dosya düzenleyicisi. Her değişiklikten önce yedek alınır, `nginx -t` çalıştırılır, hata varsa eski dosya geri konur. Geçmişten geri alınabilir.

**SSL**: Let's Encrypt (ön kontrol, otomatik yenileme, HTTPS yönlendirme); Certbot ile alınmış veya elle yüklenmiş mevcut sertifikaların listesi.

**Dosya yöneticisi**: `/` dahil tüm dosya sistemi. Oluşturma, düzenleme, taşıma, kopyalama, yeniden adlandırma, yükleme, indirme, ZIP, chmod, chown, gizli dosyalar, çöp kutusu. Büyük klasörler sayfalı, büyük dosyalar parça parça okunur. Panelin kendisi ve kritik sistem dosyaları silinemez; parola özetleri ve özel anahtarlar gösterilmez.

**Veritabanları**: MySQL, MariaDB ve PostgreSQL otomatik algılanır. Mevcut veritabanları ve kullanıcılar boyut, yetki ve bağlantı bilgisiyle listelenir. Oluşturma, düzenleme, yetki, parola, içe ve dışa aktarma, silme. Silmeden önce yedek alınır; yedek alınamazsa silinmez.

**Yedekleme**: Site, klasör, veritabanı ve sunucu yapılandırması yedekleri; elle veya her gün seçilen saatte. Sunucudaki eski yedekler (`.sql`, `.sql.gz`, `.tar.gz`, `.zip`) bulunur ve geri yüklenebilir. Geri yüklemeden önce dosya doğrulanır ve mevcut hâlin yedeği alınır.

**Sistem**: Canlı CPU/RAM/disk/ağ, süreçler, servis yönetimi, site ve servis günlükleri, işlem kayıtları (audit log).

**Güvenlik**: Argon2id, sunucu taraflı oturum, CSRF koruması, giriş limiti ve hesap kilidi, IP erişim listesi, kritik işlemlerde parola doğrulaması. Yalnızca agent root çalışır ve yalnızca tanımlı işlemleri kabul eder. Bkz. [docs/SECURITY.md](docs/SECURITY.md).

## Sınırlar

- Tek yönetici, tek sunucu. E-posta ve DNS sunucusu yönetimi yoktur.
- Web sunucusu olarak yalnızca Nginx desteklenir. 80/443 portu Apache gibi başka bir sunucudaysa kurulum hiçbir şey değiştirmeden durur.
- Yedekler aynı diskte tutulur; disk arızasına karşı düzenli olarak indirin.
- Joker (`*.ornek.com`) sertifika panelden alınamaz (DNS doğrulaması gerekir).

## Geliştirme ortamı

Gereksinimler: Node.js ≥ 22, Go ≥ 1.24, MySQL 8 veya MariaDB 10.6+.

```bash
npm ci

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
cd agent && go vet ./... && go test ./...
npm run typecheck && npm test
cd apps/api && DATABASE_URL="mysql://…/orion_test" npm run test:e2e   # gerçek MySQL ister; ayrı bir veritabanı kullanın
```

## Production kurulumu

### Gereksinimler

- Ubuntu Server 24.04 (x86_64 / arm64), root yetkisi. 22.04 de kabul edilir ancak testler 24.04 üzerinde yapılır.
- En az 1 GB RAM (derleme için 2 GB önerilir), `/opt` altında 3 GB boş alan
- İnternet erişimi (apt, npm; sistemde uygun sürüm yoksa nodejs.org ve go.dev)

### Kurulum

Kodu sunucuya alıp kurulum scriptini çalıştırın:

```bash
git clone https://github.com/kaanlatinler/orion-server-panel.git ~/orion-server-panel     # veya dosyaları kopyalayın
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
| `--api-port`, `--web-port` | Panelin yalnızca 127.0.0.1'de dinleyen iç portları. Varsayılan 4000 ve 3000; ilk kurulumda doluysa boş bir port seçilir. |
| `--ip-only` | Kayıtlı panel alan adını bırakıp IP:port adresine döner |
| `--admin-user AD` | İlk yönetici kullanıcı adı (varsayılan `admin`) |
| `--enable-firewall` | UFW kapalıysa önce SSH portlarına, sonra 80/443/panel portuna izin verip etkinleştirir |
| `--non-interactive` | Soru sormaz; ilk yönetici parolası üretilir, terminale bir kez yazılır (terminal yoksa `/etc/orion/initial-admin-password`, 0600) |
| `--mysql-defaults DOSYA` | MySQL root parolalıysa `[client]` user/password içeren dosya |

Script sırasıyla: işletim sistemini ve paketleri kontrol eder; Node.js (≥ 20.11) ve Go'yu (≥ 1.24) doğrular, yoksa resmi sürümü SHA-256 doğrulamasıyla `/opt/orion/toolchain` altına kurar; `orion` sistem kullanıcısını, dizinleri ve gizli anahtarları oluşturur; `orion_panel` veritabanını ve ona özel MySQL kullanıcısını hazırlar; agent, API ve web arayüzünü production modunda derler; migration'ları uygular; systemd servislerini kurar ve sağlıklı başladıklarını bekler; panelin Nginx yapılandırmasını oluşturup `nginx -t` ile test eder; UFW'yi kontrol eder; ilk yönetici hesabını oluşturur; sonunda `orion-doctor` ile sağlık kontrolü yapıp raporu `/etc/orion/install-report.txt` dosyasına yazar.

Script **tekrar çalıştırılabilir**: mevcut `api.env`, `agent.json`, `APP_SECRET`, veritabanı ve panel adresi korunur. **Mevcut sunucuda kurulum**: Kurulu MySQL/MariaDB/PostgreSQL, PHP, Certbot ve Composer olduğu gibi kullanılır, yanlarına ikinci bir sürüm kurulmaz. Panel alan adı zaten bir sitede tanımlıysa kurulum durur.

Mevcut web sitelerine, Orion'un oluşturmadığı Nginx dosyalarına ve systemd birimlerine dokunmaz (Orion adını taşıyan ama Orion'un oluşturmadığı bir birim bulursa `/etc/orion/backup/` altına yedekler). UFW kapalıysa, `--enable-firewall` verilmedikçe açılmaz; açılırken SSH portu (`sshd -T` ve mevcut SSH bağlantısından okunur) her zaman önce izinli yapılır.

### Güncelleme

```bash
cd ~/orion-server-panel && git pull
sudo bash update.sh
```

Yeni sürüm `/opt/orion/releases/<zaman>` altında derlenir; bu sırada çalışan panel etkilenmez. Ardından panel veritabanı yedeklenir (`/var/backups/orion/panel-*.sql.gz`), migration'lar uygulanır ve `/opt/orion/current` bağlantısı yeni sürüme çevrilir. Servisler 90 saniye içinde sağlıklı yanıt vermezse önceki sürüme ve (migration uygulandıysa) güncelleme öncesi veritabanı yedeğine otomatik dönülür. Son 3 sürüm saklanır. Panelin Nginx dosyası aynı adres ve sertifikayla yeni şablondan üretilir; testten geçmezse eskisi kalır.

```bash
sudo bash update.sh --rollback    # bir önceki sürüme dön (veritabanına dokunmaz)
sudo orion-doctor                 # servis, soket, HTTPS, sertifika, izin ve disk kontrolü
sudo orion-admin --reset          # yönetici parolasını sıfırla
```

### Kaldırma

```bash
sudo bash uninstall.sh            # paneli kaldırır; ayarları ve panel veritabanını korur
sudo bash uninstall.sh --purge    # ayarları ve panelin kendi veritabanını da siler (önce yedekler)
```

İki durumda da siteler, Nginx tanımları, sertifikalar, sizin veritabanlarınız, panelden yayınlanan uygulamalar ve `/var/backups/orion` silinmez.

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

Servisler: `orion-agent` (root, yalnızca allowlist işlemleri), `orion-api` (`orion` kullanıcısı, varsayılan 127.0.0.1:4000), `orion-web` (`orion` kullanıcısı, varsayılan 127.0.0.1:3000). Dışarıya yalnızca Nginx açılır.

### Önceki elle kurulumdan geçiş

`/opt/orion` altına elle kurulmuş eski bir panel varsa `install.sh` bunu algılar: eski dizini `/opt/orion.legacy-<zaman>` olarak saklar, `/etc/orion/api.env` ve `/etc/orion/agent.json` dosyalarını (dolayısıyla tüm panel verisini) kullanır ve servis birimlerini yeniden yazar. Panel başka bir yoldan veya PM2 ile çalışıyorsa önce o süreçleri durdurun; aksi hâlde yeni kurulum boş portlarda ikinci bir kopya olarak açılır.

### MySQL root erişimi

Ubuntu'da `root@localhost` parolasız `auth_socket` kullanır, ek ayar gerekmez. Root parolalıysa içinde `[client]`, `user=root`, `password=…` satırları olan 0600 bir dosya oluşturup kurulumu `--mysql-defaults /etc/orion/mysql-root.cnf` ile çalıştırın.

## Lisans

[MIT](LICENSE)
