import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { AppShell } from '@/components/layout/app-shell';

/**
 * Oturum çerezi yoksa giriş sayfasına yönlendirir. Bu hızlı bir ön kontroldür;
 * asıl oturum doğrulaması her API isteğinde sunucu tarafında yapılır.
 */
export default async function PanelLayout({ children }: { children: React.ReactNode }) {
  const jar = await cookies();
  if (!jar.has('orion_session')) redirect('/login');
  return <AppShell>{children}</AppShell>;
}
