import type { Metadata } from 'next';
import { ModulePlanned } from '@/components/module-planned';
import { navItem } from '@/lib/navigation';

export const metadata: Metadata = { title: navItem('/files').label };

export default function Page() {
  return <ModulePlanned href="/files" scope={["Site dizinlerinde dosya/klasör listeleme, oluşturma, düzenleme, silme", "Yükleme, indirme, ZIP oluşturma ve açma", "Path traversal koruması: yalnızca site dizinlerine erişim"]} />;
}
