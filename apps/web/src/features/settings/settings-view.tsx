'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { PageContainer, PageHeader } from '@/components/page-header';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AccountSettings } from './account-settings';
import { GeneralSettings } from './general-settings';
import { SecuritySettings } from './security-settings';
import { BackupSettings } from './backup-settings';
import { SslSettings } from './ssl-settings';

const TABS = ['account', 'security', 'general', 'ssl', 'backup'] as const;

export function SettingsView() {
  const params = useSearchParams();
  const router = useRouter();
  const requested = params.get('tab');
  const tab = TABS.find((t) => t === requested) ?? 'account';
  return (
    <PageContainer className="max-w-4xl">
      <PageHeader title="Ayarlar" description="Hesap, güvenlik ve panel ayarları." className="pb-3" />
      <Tabs value={tab} onValueChange={(v) => router.replace(v === 'account' ? '/settings' : `/settings?tab=${v}`, { scroll: false })}>
        <TabsList>
          <TabsTrigger value="account">Hesap</TabsTrigger>
          <TabsTrigger value="security">Güvenlik</TabsTrigger>
          <TabsTrigger value="general">Genel</TabsTrigger>
          <TabsTrigger value="ssl">SSL</TabsTrigger>
          <TabsTrigger value="backup">Yedekleme</TabsTrigger>
        </TabsList>
        <TabsContent value="account">
          <AccountSettings />
        </TabsContent>
        <TabsContent value="security">
          <SecuritySettings />
        </TabsContent>
        <TabsContent value="general">
          <GeneralSettings />
        </TabsContent>
        <TabsContent value="ssl">
          <SslSettings />
        </TabsContent>
        <TabsContent value="backup">
          <BackupSettings />
        </TabsContent>
      </Tabs>
    </PageContainer>
  );
}
