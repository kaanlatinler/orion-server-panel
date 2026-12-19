import type { Metadata } from 'next';
import { SubdomainDetailView } from '@/features/hosting/subdomain-detail';

export const metadata: Metadata = { title: 'Alt alan adı' };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SubdomainDetailView id={id} />;
}
