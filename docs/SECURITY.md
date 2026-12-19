# Orion Server Panel — Güvenlik modeli ve testler

Panel sunucuyu doğrudan yönettiği için güvenlik, katmanlar halinde uygulanır. Bu belge
hangi korumanın nerede olduğunu ve hangi testle doğrulandığını özetler.

## Katmanlar

| Katman | Koruma |
|---|---|
| Tarayıcı ↔ API | Argon2id parola, sunucu taraflı oturum (HttpOnly, SameSite=Strict, Secure), CSRF (çift gönderim + `x-orion-client`), Helmet/CSP, hız sınırı, 5 hatalı denemede hesap kilidi, IP erişim listesi (kendini kilitleme korumalı) |
| Kritik işlemler | Son birkaç dakikada parola doğrulaması (`@RequireReauth`): sunucu yeniden başlatma, servis durdurma, alan adı/site/veritabanı silme, yedek geri yükleme/silme, IP listesi; arayüzde ek onay penceresi |
| API girdileri | Tüm gövde ve sorgular Zod ile `strict` doğrulanır; kimlikler, servis adları, veritabanı adları, dosya yolları, log cursor'u regex ile sınırlıdır |
| API ↔ Agent | Unix socket (0660, `orion` grubu), SO_PEERCRED ile süreç kullanıcısı kontrolü, 32+ karakter token, katı JSON (bilinmeyen alan reddedilir), yalnızca kayıtlı işlemler |
| Agent | Shell yok; programlar yalnızca mutlak yol listesinden; kullanıcı verisi argüman olarak verilir, komut satırına birleştirilmez. Site işlemleri site kullanıcısıyla (`RunAs`, root reddedilir) ve `os.OpenRoot` ile site köküne hapsedilmiş olarak çalışır |
| Erişim kaybına karşı | Nginx/SSH/PHP-FPM yapılandırması değiştirilmeden veya yeniden başlatılmadan önce test edilir, başarısızsa eski dosya geri yüklenir; `ssh`, `nginx`, `mysql`, panel servisleri panelden durdurulamaz |
| Veri | Git token'ları ve ortam değişkenleri AES-256-GCM ile şifreli; yedekler root'a özel dizinde, SHA-256 ile doğrulanır; tüm işlemler audit log'a yazılır |

## Otomatik testler

- `apps/api/test/security.e2e.spec.ts` (gerçek MySQL ile):
  - 14 korumalı uç noktanın oturumsuz erişimi 401, sahte oturum çerezi 401
  - CSRF token'sız 5 farklı durum değiştiren istek 403 ve agent'a hiç ulaşmıyor
  - Dosya yöneticisinde `..`, ters bölü, NUL içeren yollar 400
  - Servis adında `;`, `&&`, `$( )` ve geçersiz işlemler 400; log cursor enjeksiyonu 400
  - Veritabanı adında SQL enjeksiyonu (`'`, `` ` ``, `.`) 400
  - Yedek kimliğinde yol enjeksiyonu reddi; log uç noktasında serbest dosya adı reddi
  - Geri yükleme, yedek silme ve servis durdurma için yeniden doğrulama
  - 5 hatalı girişte hesap kilidi; giriş uç noktasında 429 hız sınırı
  - Hata yanıtlarında yığın izi / iç yol sızmaması
- `apps/api/test/auth.e2e.spec.ts`: çerez bayrakları, CSRF, yeniden doğrulama, IP listesi kendini kilitleme koruması.
- Agent (`go test ./...`): yol temizleme (`CleanRel`), dosya işlemlerinde sembolik bağlantı ve kök dışı erişim, log dosyasında sembolik bağlantı ve serbest dosya adı reddi, servis allowlist ve kritik servis koruması, yedek kimliği doğrulaması ve bozulmuş yedeğin reddi, katı JSON çözümleme.

## Elle doğrulananlar (Faz 4–5)

- Sembolik bağlantıyla `/etc/passwd` ve başka bir sitenin dosyalarına erişim denemesi engellendi.
- `CREATE USER` / `USE mysql` içeren zararlı bir `.sql` dosyası içe aktarılamadı, geçici kullanıcı temizlendi.
- Değiştirilmiş yedek dosyası geri yüklenmedi (sağlama toplamı hatası).

## Bilinen sınırlar

- Yedekler varsayılan olarak aynı diskte durur; disk arızasına karşı düzenli indirme veya harici depolama gerekir.
- Let's Encrypt, gerçek systemd ve journalctl geliştirme ortamında taklit edildi; production sunucuda ilk kullanımda gözlenmeli.
- Panel tek yönetici hesabı için tasarlandı; rol tabanlı yetki yoktur.
