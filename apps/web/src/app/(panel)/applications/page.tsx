import type { Metadata } from 'next';
import { ModulePlanned } from '@/components/module-planned';
import { navItem } from '@/lib/navigation';

export const metadata: Metadata = { title: navItem('/applications').label };

export default function Page() {
  return <ModulePlanned href="/applications" scope={["Node.js ve Python süreçlerini başlatma, durdurma, yeniden başlatma", "Otomatik başlatma (systemd)", "Canlı uygulama logları"]} />;
}
