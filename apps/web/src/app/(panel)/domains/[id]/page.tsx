import type { Metadata } from 'next';
import { DomainDetailView } from '@/features/hosting/domain-detail';

export const metadata: Metadata = { title: 'Alan adı' };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <DomainDetailView id={id} />;
}
