import type { Metadata } from 'next';
import { Suspense } from 'react';
import { WebsiteDetailView } from '@/features/websites/website-detail';

export const metadata: Metadata = { title: 'Web sitesi' };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <Suspense>
      <WebsiteDetailView id={id} />
    </Suspense>
  );
}
