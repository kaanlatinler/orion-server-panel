# Katkıda bulunma

Hata bildirimleri, öneriler ve pull request'ler memnuniyetle karşılanır.

## Hata bildirme

Konu (issue) açarken Ubuntu sürümünü, panel sürümünü (`/etc/orion/install-report.txt`), yaptığınız işlemi, beklediğiniz ve aldığınız sonucu yazın. `sudo orion-doctor` ve `journalctl -u orion-api -u orion-agent -n 100` çıktısı yardımcı olur. Paylaşmadan önce alan adı, IP ve kişisel bilgileri silin. `/etc/orion` altındaki dosyaları paylaşmayın.

**Güvenlik açıklarını herkese açık konuda yazmayın**; deponun *Security > Report a vulnerability* bölümünü kullanın.

## Geliştirme

1. Depoyu çatallayıp (fork) bir dal açın.
2. Ortamı [README](README.md#geliştirme-ortamı) ile kurun. Mimari, kod standartları ve güvenlik kuralları [AGENTS.md](AGENTS.md) içindedir; insanlar için de geçerlidir.
3. Değişikliğinize test ekleyin ve çalıştırın:

   ```bash
   cd agent && go vet ./... && go test ./... && cd ..
   npm run typecheck && npm test && npm run build
   cd apps/api && DATABASE_URL="mysql://…/test_db" npm run test:e2e
   ```

4. Kurulum scriptlerine veya agent'a dokunduysanız atılabilir bir Ubuntu 24.04 sanal makinesinde `install.sh`'i iki kez, ardından `update.sh` ve `uninstall.sh`'i çalıştırın.

## Pull request

- Tek konuya odaklanın; neyi neden değiştirdiğinizi ve nasıl denediğinizi yazın.
- Arayüz değişikliklerine ekran görüntüsü ekleyin.
- Büyük değişikliklerden önce konu açıp yaklaşımı tartışın.

Katkılarınız projenin [MIT lisansı](LICENSE) ile yayınlanır.
