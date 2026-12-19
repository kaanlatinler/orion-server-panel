import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { diskStorage } from 'multer';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { HostingModule } from '../hosting/hosting.module';
import { DeploymentsService } from './deployments.service';
import { RuntimesController, WebsitesController } from './websites.controller';
import { WebsitesService } from './websites.service';

@Module({
  imports: [
    HostingModule,
    MulterModule.registerAsync({
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => {
        mkdirSync(config.upload.dir, { recursive: true, mode: 0o750 });
        return {
          storage: diskStorage({
            destination: config.upload.dir,
            // Orijinal ad diske hiç yazılmaz; rastgele ad kullanılır.
            filename: (_req, _file, cb) => cb(null, `up-${Date.now()}-${randomBytes(12).toString('hex')}`),
          }),
          limits: { fileSize: config.upload.maxBytes, files: 1, fields: 10 },
        };
      },
    }),
  ],
  controllers: [WebsitesController, RuntimesController],
  providers: [WebsitesService, DeploymentsService],
})
export class WebsitesModule {}
