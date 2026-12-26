import { Module } from '@nestjs/common';
import { UploadMulterModule } from '../common/upload';
import { HostingModule } from '../hosting/hosting.module';
import { ServerFilesController } from './server-files.controller';
import { FilesController } from './files.controller';

@Module({
  imports: [HostingModule, UploadMulterModule],
  controllers: [FilesController, ServerFilesController],
})
export class FilesModule {}
