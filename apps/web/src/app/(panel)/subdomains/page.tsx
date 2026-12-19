import type { Metadata } from 'next';
import { ModulePlanned } from '@/components/module-planned';
import { navItem } from '@/lib/navigation';

export const metadata: Metadata = { title: navItem('/subdomains').label };

export default function Page() {
  return <ModulePlanned href="/subdomains" scope={["Mevcut alan adına alt alan adı ekleme", "Her alt alan adı için ayrı dizin ve Nginx yapılandırması", "SSL desteği ve DNS yönlendirme bilgisi"]} />;
}
