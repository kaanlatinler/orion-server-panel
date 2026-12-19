import type { Metadata } from 'next';
import { WebsitesView } from '@/features/websites/websites-view';
import { navItem } from '@/lib/navigation';

export const metadata: Metadata = { title: navItem('/websites').label };

export default async function Page({ searchParams }: { searchParams: Promise<{ create?: string; site?: string }> }) {
  const { create, site } = await searchParams;
  return <WebsitesView initialCreate={create === '1'} preselect={site && /^(domain|subdomain):c[a-z0-9]{20,32}$/.test(site) ? site : undefined} />;
}
