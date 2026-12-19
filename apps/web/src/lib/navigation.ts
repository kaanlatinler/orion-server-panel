import {
  Activity,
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
      { href: '/websites', label: 'Web Siteleri', icon: AppWindow, phase: 3, description: 'Static, PHP, Node.js ve Python sitelerini yayınlayın.' },
      { href: '/domains', label: 'Alan Adları', icon: Globe, phase: 2, description: 'Alan adı ekleyin, Nginx yapılandırmasını otomatik oluşturun.' },
      { href: '/subdomains', label: 'Alt Alan Adları', icon: Network, phase: 2, description: 'Mevcut alan adlarına alt alan adı ekleyin.' },
      { href: '/applications', label: 'Uygulamalar', icon: SquareStack, phase: 3, description: 'Node.js ve Python süreçlerini yönetin.' },
      { href: '/ssl', label: 'SSL Sertifikaları', icon: ShieldCheck, phase: 2, description: "Let's Encrypt sertifikalarını oluşturun ve yenileyin." },
    ],
  },
  {
    label: 'Araçlar',
    items: [
      { href: '/files', label: 'Dosya Yöneticisi', icon: FolderOpen, phase: 4, description: 'Site dosyalarını tarayıcıdan yönetin.' },
      { href: '/databases', label: 'Veritabanları', icon: Database, phase: 4, description: 'MySQL veritabanı ve kullanıcılarını yönetin.' },
      { href: '/backups', label: 'Yedekler', icon: ArchiveRestore, phase: 5, description: 'Site ve veritabanı yedekleri oluşturun, geri yükleyin.' },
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
