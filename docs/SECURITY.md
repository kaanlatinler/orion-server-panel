# Orion Server Panel — Güvenlik modeli ve testler

Panel sunucuyu doğrudan yönettiği için güvenlik, katmanlar halinde uygulanır. Bu belge
hangi korumanın nerede olduğunu ve hangi testle doğrulandığını özetler.

## Bilmeniz gereken

**Panel yöneticisi sunucuda root'a eşdeğerdir.** Dosya yöneticisi tüm dosya sisteminde root yetkisiyle çalışır; cron, systemd veya SSH dosyalarını düzenleyebilen biri istediği komutu çalıştırabilir. Aşağıdaki korumalar panele yetkisiz girişi, girdiyle kaçışları ve **kazaları** önler; panel parolasını ele geçiren birini durdurmaz. Güçlü bir parola kullanın ve mümkünse Ayarlar > Güvenlik'ten IP erişim listesi tanımlayın.

Güvenlik açığı bildirmek için herkese açık bir konu (issue) açmayın; deponun **Security > Report a vulnerability** bölümünü kullanın.

## Katmanlar

| Katman | Koruma |
|---|---|
| Tarayıcı ↔ API | Argon2id parola, sunucu taraflı oturum (HttpOnly, SameSite=Strict, Secure), CSRF (çift gönderim + `x-orion-client`), Helmet/CSP, hız sınırı, 5 hatalı denemede hesap kilidi, IP erişim listesi (kendini kilitleme korumalı) |
| Kritik işlemler | Son birkaç dakikada parola doğrulaması (`@RequireReauth`): sunucu yeniden başlatma, servis durdurma, alan adı/site/veritabanı silme, yedek geri yükleme/silme, IP listesi; arayüzde ek onay penceresi |
| API girdileri | Tüm gövde ve sorgular Zod ile `strict` doğrulanır; kimlikler, servis adları, veritabanı adları, dosya yolları, log cursor'u regex ile sınırlıdır |
| API ↔ Agent | Unix socket (0660, `orion` grubu), SO_PEERCRED ile süreç kullanıcısı kontrolü, 32+ karakter token, katı JSON (bilinmeyen alan reddedilir), yalnızca kayıtlı işlemler |
| Agent | Shell yok; programlar yalnızca mutlak yol listesinden; kullanıcı verisi argüman olarak verilir, komut satırına birleştirilmez. Site işlemleri site kullanıcısıyla (`RunAs`, root reddedilir) ve `os.OpenRoot` ile site köküne hapsedilmiş olarak çalışır |
| Dosya yöneticisi | `/`, `/etc`, `/usr`, `/boot`, `/var/lib/mysql`, `/etc/passwd`, panelin dizinleri gibi yollar silinemez, taşınamaz, toplu chmod/chown yapılamaz. `/etc/shadow`, özel anahtarlar ve panelin gizli dosyaları okunamaz ve indirilemez (sembolik bağlantıyla da). Her değişiklik parola doğrulaması ister, silme çöp kutusuna taşır |
| Veritabanları | Sistem veritabanları, yönetici hesapları ve panelin veritabanı değiştirilemez. Silmeden önce yedek alınır. İçe aktarılan SQL yalnızca hedef veritabanında yetkili geçici hesapla çalışır |
| Erişim kaybına karşı | Nginx/SSH/PHP-FPM yapılandırması değiştirilmeden veya yeniden başlatılmadan önce test edilir, başarısızsa eski dosya geri yüklenir; `ssh`, `nginx`, `mysql`, panel servisleri panelden durdurulamaz |
| Veri | Git token'ları ve ortam değişkenleri AES-256-GCM ile şifreli; yedekler root'a özel dizinde, SHA-256 ile doğrulanır; tüm işlemler audit log'a yazılır |

## Otomatik testler

- `apps/api/test/security.e2e.spec.ts` (gerçek MySQL ile):
  - Tüm korumalı uç noktaların oturumsuz erişimi 401, sahte oturum çerezi 401
  - CSRF token'sız durum değiştiren istekler 403 ve agent'a hiç ulaşmıyor
  - Dosya yöneticisinde `..`, ters bölü, NUL içeren yollar 400
  - Servis adında `;`, `&&`, `$( )` ve geçersiz işlemler 400; log cursor enjeksiyonu 400
  - Veritabanı adında SQL enjeksiyonu (`'`, `` ` ``, `.`) 400
  - Yedek kimliğinde yol enjeksiyonu reddi; log uç noktasında serbest dosya adı reddi
  - Geri yükleme, yedek silme ve servis durdurma için yeniden doğrulama
  - 5 hatalı girişte hesap kilidi; giriş uç noktasında 429 hız sınırı
  - Hata yanıtlarında yığın izi / iç yol sızmaması
- `apps/api/test/auth.e2e.spec.ts`: çerez bayrakları, CSRF, yeniden doğrulama, IP listesi kendini kilitleme koruması.
- Agent (`go test ./...`): yol temizleme (`CleanRel`), dosya işlemlerinde sembolik bağlantı ve kök dışı erişim, log dosyasında sembolik bağlantı ve serbest dosya adı reddi, servis allowlist ve kritik servis koruması, yedek kimliği doğrulaması ve bozulmuş yedeğin reddi, katı JSON çözümleme.

## Gerçek sunucu testleri

Ubuntu 24.04 + systemd üzerinde, panelden önce Nginx siteleri, MySQL/PostgreSQL ya da MariaDB, eski yedekler ve 3000 portunda çalışan bir uygulama bulunan sunuculara kurularak denendi:

- Kurulum, yeniden kurulum, güncelleme ve kaldırma; mevcut Nginx dosyaları ve paketler değişmedi.
- Mevcut sitelerin düzenlenmesi, hatalı Nginx yapılandırmasının geri alınması, kaldırılan sitenin geçmişten geri getirilmesi.
- Korunan yollar, gizli dosyalar, sembolik bağlantıyla kaçış, ZIP içinde `../` (zip slip), kabuk karakterli dosya adları.
- SQL enjeksiyonu denemeleri, sistem veritabanlarının korunması, parolaların günlüklere yazılmaması.
- Bozulmuş yedeğin reddi, site/veritabanı/Nginx geri yükleme.
- Sertifika alma ve yenileme, yerel bir ACME sunucusuyla (Pebble).

## Bilinen sınırlar

- Yedekler varsayılan olarak aynı diskte durur; disk arızasına karşı düzenli indirme veya harici depolama gerekir.
- Let's Encrypt'in canlı sunucusuyla test edilmedi; aynı protokolü uygulayan Pebble ile denendi.
- Panel tek yönetici hesabı için tasarlandı; rol tabanlı yetki yoktur.
