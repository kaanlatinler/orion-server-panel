import { Module } from '@nestjs/common';
import { HostingModule } from '../hosting/hosting.module';
import { SettingsModule } from '../settings/settings.module';
import { BackupsController } from './backups.controller';
import { BackupsService } from './backups.service';

@Module({ imports: [HostingModule, SettingsModule], controllers: [BackupsController], providers: [BackupsService], exports: [BackupsService] })
export class BackupsModule {}
