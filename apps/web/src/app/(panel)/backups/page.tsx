import type { Metadata } from 'next';
import { ModulePlanned } from '@/components/module-planned';
import { navItem } from '@/lib/navigation';

export const metadata: Metadata = { title: navItem('/backups').label };

export default function Page() {
  return <ModulePlanned href="/backups" scope={["Site dosyası ve veritabanı yedekleri", "Yedek listeleme, indirme, geri yükleme ve eski yedekleri silme", "Kısıtlı erişimli yedek dizini, ileride S3 uyumlu depolama"]} />;
}
