import type { Metadata } from 'next';
import { ServicesView } from '@/features/server/services-view';

export const metadata: Metadata = { title: 'Servisler' };

export default function Page() {
  return <ServicesView />;
}
