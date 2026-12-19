import { Module } from '@nestjs/common';
import { MetricsHub } from './metrics.hub';
import { SystemController } from './system.controller';

@Module({ controllers: [SystemController], providers: [MetricsHub] })
export class SystemModule {}
