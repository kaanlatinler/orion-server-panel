import type { Metadata } from 'next';
import { DomainsView } from '@/features/hosting/domains-view';
import { navItem } from '@/lib/navigation';

export const metadata: Metadata = { title: navItem('/domains').label };

export default async function Page({ searchParams }: { searchParams: Promise<{ add?: string }> }) {
  const { add } = await searchParams;
  return <DomainsView initialAdd={add === '1'} />;
}
