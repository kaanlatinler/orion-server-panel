import { Controller, Get } from '@nestjs/common';
import { AppStatus, SiteStatus, SslStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly prisma: PrismaService) {}

  /** Özet sayılar doğrudan panel veritabanından okunur (sahte veri yok). */
  @Get('summary')
  async summary() {
    const soon = new Date(Date.now() + 14 * 86_400_000);
    const [domains, subdomains, activeDomains, activeSubdomains, runningNodeApps, databases, sslActive, sslExpiring, sslFailed, sslTotal] =
      await this.prisma.$transaction([
        this.prisma.domain.count(),
        this.prisma.subdomain.count(),
        this.prisma.domain.count({ where: { status: SiteStatus.ACTIVE } }),
        this.prisma.subdomain.count({ where: { status: SiteStatus.ACTIVE } }),
        this.prisma.application.count({ where: { runtime: 'NODE', status: AppStatus.RUNNING } }),
        this.prisma.managedDatabase.count(),
        this.prisma.certificate.count({ where: { status: SslStatus.ACTIVE, expiresAt: { gt: soon } } }),
        this.prisma.certificate.count({ where: { status: { in: [SslStatus.ACTIVE, SslStatus.EXPIRING] }, expiresAt: { lte: soon, gt: new Date() } } }),
        this.prisma.certificate.count({ where: { status: { in: [SslStatus.FAILED, SslStatus.EXPIRED] } } }),
        this.prisma.certificate.count(),
      ]);
    return {
      domains,
      subdomains,
      activeWebsites: activeDomains + activeSubdomains,
      runningNodeApps,
      databases,
      ssl: { total: sslTotal, active: sslActive, expiringSoon: sslExpiring, failed: sslFailed },
    };
  }
}
