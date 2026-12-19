import type { Metadata } from 'next';
import { ModulePlanned } from '@/components/module-planned';
import { navItem } from '@/lib/navigation';

export const metadata: Metadata = { title: navItem('/domains').label };

export default function Page() {
  return <ModulePlanned href="/domains" scope={["Alan adı ekleme ve silme", "Site dizini ve Nginx virtual host oluşturma, nginx -t ile test ve güvenli reload", "Siteyi etkinleştirme / devre dışı bırakma, document root değiştirme", "Gerekli DNS A / AAAA kayıtlarının gösterilmesi (DNS otomatik değiştirilmez)"]} />;
}
