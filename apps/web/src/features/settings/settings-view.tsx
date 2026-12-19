'use client';
import { PageContainer, PageHeader } from '@/components/page-header';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AccountSettings } from './account-settings';
import { GeneralSettings } from './general-settings';
import { SecuritySettings } from './security-settings';

export function SettingsView() {
  return (
    <PageContainer className="max-w-4xl">
      <PageHeader title="Ayarlar" description="Hesap, güvenlik ve panel ayarları." className="pb-3" />
      <Tabs defaultValue="account">
        <TabsList>
          <TabsTrigger value="account">Hesap</TabsTrigger>
          <TabsTrigger value="security">Güvenlik</TabsTrigger>
          <TabsTrigger value="general">Genel</TabsTrigger>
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
      </Tabs>
    </PageContainer>
  );
}
