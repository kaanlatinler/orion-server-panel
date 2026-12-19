import { Module } from '@nestjs/common';
import { UploadMulterModule } from '../common/upload';
import { HostingModule } from '../hosting/hosting.module';
import { FilesController } from './files.controller';

@Module({
  imports: [HostingModule, UploadMulterModule],
  controllers: [FilesController],
})
export class FilesModule {}
