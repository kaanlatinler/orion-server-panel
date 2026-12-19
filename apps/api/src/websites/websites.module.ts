import { Module } from '@nestjs/common';
import { UploadMulterModule } from '../common/upload';
import { HostingModule } from '../hosting/hosting.module';
import { DeploymentsService } from './deployments.service';
import { RuntimesController, WebsitesController } from './websites.controller';
import { WebsitesService } from './websites.service';

@Module({
  imports: [
    HostingModule,
    UploadMulterModule,
  ],
  controllers: [WebsitesController, RuntimesController],
  providers: [WebsitesService, DeploymentsService],
})
export class WebsitesModule {}
