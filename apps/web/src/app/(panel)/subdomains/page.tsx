import type { Metadata } from 'next';
import { SubdomainsView } from '@/features/hosting/subdomains-view';
import { navItem } from '@/lib/navigation';

export const metadata: Metadata = { title: navItem('/subdomains').label };

export default function Page() {
  return <SubdomainsView />;
}
