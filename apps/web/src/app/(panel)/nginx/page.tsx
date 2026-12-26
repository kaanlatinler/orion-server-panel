import type { Metadata } from 'next';
import { NginxView } from '@/features/hosting/nginx-view';
import { navItem } from '@/lib/navigation';

export const metadata: Metadata = { title: navItem('/nginx').label };

export default function Page() {
  return <NginxView />;
}
