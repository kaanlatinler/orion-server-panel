import type { Metadata } from 'next';
import { SslView } from '@/features/hosting/ssl-view';
import { navItem } from '@/lib/navigation';

export const metadata: Metadata = { title: navItem('/ssl').label };

export default function Page() {
  return <SslView />;
}
