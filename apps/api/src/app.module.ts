import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AgentModule } from './agent/agent.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { IpAllowlistGuard, SessionGuard } from './auth/guards';
import { SessionCleanupService } from './auth/session-cleanup.service';
import { ConfigModule } from './config/config.module';
import { CryptoModule } from './crypto/crypto.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { HealthController } from './health/health.controller';
import { HostingModule } from './hosting/hosting.module';
import { WebsitesModule } from './websites/websites.module';
import { FilesModule } from './files/files.module';
import { DatabasesModule } from './databases/databases.module';
import { LogsModule } from './logs/logs.module';
import { BackupsModule } from './backups/backups.module';
import { PrismaModule } from './prisma/prisma.module';
import { SettingsModule } from './settings/settings.module';
import { SystemModule } from './system/system.module';

@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    CryptoModule,
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 600 }]),
    AuditModule,
    SettingsModule,
    AuthModule,
    AgentModule,
    SystemModule,
    DashboardModule,
    HostingModule,
    WebsitesModule,
    FilesModule,
    DatabasesModule,
    LogsModule,
    BackupsModule,
  ],
  controllers: [HealthController],
  providers: [
    SessionCleanupService,
    // Sıra önemli: önce IP, sonra hız limiti, sonra oturum/CSRF/yeniden doğrulama.
    { provide: APP_GUARD, useClass: IpAllowlistGuard },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: SessionGuard },
  ],
})
export class AppModule {}
