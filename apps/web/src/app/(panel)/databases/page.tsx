import type { Metadata } from 'next';
import { ModulePlanned } from '@/components/module-planned';
import { navItem } from '@/lib/navigation';

export const metadata: Metadata = { title: navItem('/databases').label };

export default function Page() {
  return <ModulePlanned href="/databases" scope={["MySQL veritabanı ve kullanıcı oluşturma / silme", "Yetki verme, parola değiştirme, boyut görüntüleme", "SQL içe ve dışa aktarma"]} />;
}
