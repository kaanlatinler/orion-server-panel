import {
  Activity,
  FileCog,
  AppWindow,
  ArchiveRestore,
  Cog,
  Database,
  FileText,
  FolderOpen,
  Globe,
  LayoutDashboard,
  type LucideIcon,
  Network,
  Server,
  ShieldCheck,
  SquareStack,
} from 'lucide-react';

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Modülün tamamlanacağı faz; henüz hazır olmayan modüller için gösterilir. */
  phase?: number;
  description: string;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAVIGATION: NavGroup[] = [
  {
    label: 'Genel',
    items: [{ href: '/', label: 'Dashboard', icon: LayoutDashboard, description: 'Sunucunun genel durumu ve canlı kaynak kullanımı.' }],
  },
  {
    label: 'Barındırma',
    items: [
      { href: '/websites', label: 'Web Siteleri', icon: AppWindow, description: 'Static, PHP, Node.js ve Python sitelerini yayınlayın.' },
      { href: '/domains', label: 'Alan Adları', icon: Globe, description: 'Alan adı ekleyin, Nginx yapılandırmasını otomatik oluşturun.' },
      { href: '/subdomains', label: 'Alt Alan Adları', icon: Network, description: 'Mevcut alan adlarına alt alan adı ekleyin.' },
      { href: '/applications', label: 'Uygulamalar', icon: SquareStack, description: 'Node.js ve Python süreçlerini yönetin.' },
      { href: '/ssl', label: 'SSL Sertifikaları', icon: ShieldCheck, description: 'Sunucudaki tüm sertifikaları görün, oluşturun ve yenileyin.' },
      { href: '/nginx', label: 'Nginx', icon: FileCog, description: 'Nginx yapılandırma dosyaları ve değişiklik geçmişi.' },
    ],
  },
  {
    label: 'Araçlar',
    items: [
      { href: '/files', label: 'Dosya Yöneticisi', icon: FolderOpen, description: 'Sunucudaki tüm dosyaları tarayıcıdan yönetin.' },
      { href: '/databases', label: 'Veritabanları', icon: Database, description: 'MySQL, MariaDB ve PostgreSQL veritabanlarını yönetin.' },
      { href: '/backups', label: 'Yedekler', icon: ArchiveRestore, description: 'Site, veritabanı ve yapılandırma yedekleri.' },
    ],
  },
  {
    label: 'Sistem',
    items: [
      { href: '/server', label: 'Sunucu', icon: Server, description: 'Donanım, disk ve çalışan süreçler.' },
      { href: '/services', label: 'Servisler', icon: Activity, description: 'systemd servislerinin durumu.' },
      { href: '/logs', label: 'Loglar', icon: FileText, description: 'Panel işlem kayıtları ve sistem logları.' },
      { href: '/settings', label: 'Ayarlar', icon: Cog, description: 'Hesap, güvenlik ve panel ayarları.' },
    ],
  },
];

export const ALL_NAV_ITEMS = NAVIGATION.flatMap((g) => g.items);

export function navItem(href: string): NavItem {
  const item = ALL_NAV_ITEMS.find((i) => i.href === href);
  if (!item) throw new Error(`Bilinmeyen sayfa: ${href}`);
  return item;
}
