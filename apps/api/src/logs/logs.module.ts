import { Module } from '@nestjs/common';
import { HostingModule } from '../hosting/hosting.module';
import { LogsController } from './logs.controller';

@Module({ imports: [HostingModule], controllers: [LogsController] })
export class LogsModule {}
