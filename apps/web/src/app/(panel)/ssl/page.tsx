import type { Metadata } from 'next';
import { ModulePlanned } from '@/components/module-planned';
import { navItem } from '@/lib/navigation';

export const metadata: Metadata = { title: navItem('/ssl').label };

export default function Page() {
  return <ModulePlanned href="/ssl" scope={["Let's Encrypt (Certbot) ile sertifika oluşturma ve yenileme", "Öncesinde DNS ve HTTP doğrulaması", "Bitiş tarihi takibi, otomatik yenileme, HTTPS yönlendirmesi"]} />;
}
