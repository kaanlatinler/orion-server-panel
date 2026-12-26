# AGENTS.md

Bu depoda çalışan yapay zekâ ajanları (ve yeni geliştiriciler) için rehber. Ayrıntılı mimari: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), API: [docs/API.md](docs/API.md), güvenlik: [docs/SECURITY.md](docs/SECURITY.md).

## Proje

Tek Ubuntu sunucuyu yöneten web paneli. **Gerçek üretim sunucusunda root yetkisiyle iş yapar**: hatalı bir değişiklik siteleri kapatabilir veya veri kaybettirebilir. Öncelik: güvenlik, güvenilirlik, performans, kolaylık.

```
Tarayıcı → Nginx → apps/web (Next.js)          arayüz, sır tutmaz
                 → apps/api (NestJS)           kimlik, yetki, doğrulama, audit, MySQL (Prisma)
                      └ Unix socket → agent (Go, root)   Nginx, dosya, MySQL/PostgreSQL, systemd, certbot
```

| Dizin | İçerik |
|---|---|
| `agent/internal/ops` | İşlem kaydı (`reg`/`regL`): API'nin çağırabildiği her şey burada tanımlıdır |
| `agent/internal/hosting` | İş mantığı: `external/nginxconf/nginxedit/sslext` (mevcut siteler), `rootfs*/guard` (sunucu dosyaları), `fsops` (site dosyaları), `mysql/postgres/sqlfilter`, `backup/backupext/confbackup` |
| `agent/internal/execx` | Program çalıştırma; `Binaries` izinli program listesidir |
| `agent/internal/{config,server,metrics}` | Yapılandırma, socket ve kimlik doğrulama, ölçümler |
| `apps/api/src/<modül>` | Controller (şema + yetki) ve service. `agent/agent.types.ts` agent işlemlerinin tipleridir |
| `apps/api/prisma` | Şema ve migration'lar |
| `apps/web/src/{app,features,components,hooks,lib}` | Sayfalar, modül bileşenleri, ortak UI, istemci yardımcıları |
| `deploy`, `install.sh`, `update.sh`, `uninstall.sh` | Kurulum; ortak fonksiyonlar `deploy/lib/common.sh` |

## Komutlar

```bash
npm ci
cd agent && go vet ./... && go test ./...
npm run typecheck && npm test
cd apps/api && DATABASE_URL="mysql://…/test_db" npm run test:e2e   # gerçek MySQL ister
npm run build
bash -n install.sh update.sh uninstall.sh deploy/lib/common.sh
```

Geliştirme ortamı README'dedir. Kurulum: `sudo bash install.sh`, güncelleme: `sudo bash update.sh`, sağlık: `sudo orion-doctor`.

## Kodlama standartları

- Kullanıcıya görünen metinler, yorumlar ve commit mesajları Türkçe; tanımlayıcılar İngilizce.
- TypeScript `strict`; `any` kullanmayın. Go: `gofmt`, `go vet` temiz.
- Yorum "neden"i açıklar. Mevcut yardımcıları kullanın, gereksiz bağımlılık eklemeyin.
- Hata mesajı ne olduğunu ve ne yapılacağını söyler. Agent'ta kullanıcıya gösterilecek hata `opErr(...)`, API'de `AppError(kod, mesaj)`.

## API ve veritabanı

- Önek `/api/v1`. Gövde ve sorgu `parseBody(zodŞeması, girdi)` ile, `.strict()` doğrulanır.
- Tüm uç noktalar varsayılan olarak oturum ister; `@Public()` yalnızca giriş ve sağlık içindir.
- Silen, üzerine yazan, yetki değiştiren veya hassas veri döndüren uç noktaya `@RequireReauth()` ekleyin.
- Değişiklik yapan işlemler `AuditService.run(...)` içinde yürür. Audit alanlarına parola, token veya dosya içeriği yazmayın.
- Panel veritabanı (Prisma) yalnızca panelin kayıtlarını tutar: kullanıcı, oturum, audit, ayar, panelden eklenen siteler, dağıtım, yedek, geri yükleme. **Panel dışı siteler, veritabanları ve sertifikalar kaydedilmez, her seferinde sunucudan okunur.**
- Şema değişikliği yeni bir migration ister (`npx prisma migrate dev --name …`). Yayınlanmış migration değiştirilmez. Geri dönüş önceki kodla çalışabilsin diye sütun silme ve yeniden adlandırmadan kaçının.

## Güvenlik kuralları (ihlal edilemez)

1. Shell yok: `sh -c`, `bash -c` ve birleştirilmiş komut metni kullanılmaz. Yalnızca `execx` + `Binaries` + argüman dizisi. Kullanıcı girdisi seçenek yerine geçemesin diye `--` kullanın.
2. Girdi hem API'de (Zod) hem agent'ta doğrulanır. Agent, API'ye güvenmez.
3. Dosya yolu: site dosyalarında `os.OpenRoot`, sunucu genelinde `locate()`/`openat2` + `guard()`. Yolu denetleyip sonra aynı metinle yeniden açmayın.
4. SQL'de adlar `ident`/`pgIdent`, değerler `sqlString`/`pgString` ile. Yüklenen SQL asla root ile çalıştırılmaz.
5. Yapılandırma değişikliği: yedekle, atomik yaz, test et, yeniden yükle; başarısızsa geri koy. `editByFile` / `confbackup.go` bunu yapar.
6. Panel dışı bir Nginx dosyası yeniden üretilmez; yalnızca gereken satırlar düzenlenir.
7. Veri silen işlemden önce yedek veya çöp kutusu. Yedek alınamazsa işlem yapılmaz.
8. Parola, token ve anahtarlar loga, hata mesajına, audit'e, arayüze ve süreç argümanlarına yazılmaz.

## Korunması gereken bileşenler

- Panelin kendisi: `/opt/orion`, `/etc/orion`, `/var/lib/orion`, `/run/orion`, `orion_panel` veritabanı, panelin Nginx dosyası.
- Erişimi kesenler: `ssh`, `nginx`, `mysql`/`mariadb`, `orion-*` servisleri panelden durdurulamaz.
- Sistem yolları ve hesaplar: `agent/internal/hosting/guard.go`, `mysql.go` ve `postgres.go` içindeki listeler. Daraltmayın; daraltmak gerekiyorsa testle gerekçelendirin.
- `install.sh` mevcut sunucuda çalışır: kurulu paketleri, siteleri, veritabanı sunucusunu ve UFW'yi değiştirmez. Tekrar çalıştırılabilir kalmalıdır.
- Agent yapılandırması katı çözülür. Yeni ayarı `agent.json`'a yazmayın, kodda varsayılan verin; yoksa eski sürüme dönüş bozulur.
- Yol ve servis adını koda gömmeyin: `Config` içindeki `InstallDir`, `ConfigDir`, `DataDir`, `PanelServices` kullanılır (farklı düzende kurulu paneller `agent.json` ile değiştirir).
- `orion-agent.service` içine `RestrictSUIDSGID` eklemeyin: systemd `openat2()` çağrısını kapatır ve dosya yöneticisi çalışmaz.
- Docker kullanılmaz.

## Yeni özellik ekleme

1. **Agent**: `hosting` içinde fonksiyon ve birim testi; `ops` içinde katı parametre yapısıyla kayıt.
2. **API**: `agent.types.ts` içine tip; controller'da şema, `@RequireReauth()`, audit. `security.e2e.spec.ts` içine yetkisiz erişim, CSRF ve kötü girdi testi.
3. **Web**: `features/<modül>`; veri `react-query`, değişiklik `useAction`, yıkıcı işlemde onay penceresi. Yükleniyor, boş ve hata durumları.
4. **Deploy**: Yeni paket, dizin veya izin gerekiyorsa `common.sh`, `orion-doctor` ve `uninstall.sh`.
5. Belgeler: README, `docs/API.md`, gerekiyorsa `docs/SECURITY.md`.
6. systemd'li gerçek bir Ubuntu 24.04'te deneyin. Birim testleri systemd kısıtlarını, Nginx ve veritabanı sürüm farklarını yakalamaz. **Üretim sunucusunda denemeyin.**

Sahte veri, taklit liste veya yalnızca görünen düğme eklemeyin. Çalışmayan özelliği tamamlandı olarak işaretlemeyin; eksikleri açıkça yazın.
