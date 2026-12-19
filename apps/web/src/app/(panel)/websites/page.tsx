import type { Metadata } from 'next';
import { ModulePlanned } from '@/components/module-planned';
import { navItem } from '@/lib/navigation';

export const metadata: Metadata = { title: navItem('/websites').label };

export default function Page() {
  return <ModulePlanned href="/websites" scope={["Static site: dosya ve ZIP yükleme, otomatik açma", "PHP site: sürüm seçimi, PHP-FPM, Laravel ve Composer desteği", "Node.js uygulaması: port, ortam değişkenleri, systemd/PM2, Nginx reverse proxy", "Python uygulaması: virtualenv, requirements, systemd servisi", "Git ile yayınlama: depo, branch, build/start komutu, deploy logları"]} />;
}
