import type { Metadata } from 'next';
import { ServerView } from '@/features/server/server-view';

export const metadata: Metadata = { title: 'Sunucu' };

export default function Page() {
  return <ServerView />;
}
