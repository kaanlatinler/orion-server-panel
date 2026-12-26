import { Module } from '@nestjs/common';
import { UploadMulterModule } from '../common/upload';
import { BackupsModule } from '../backups/backups.module';
import { DatabasesController } from './databases.controller';
import { DatabasesService } from './databases.service';

@Module({
  imports: [UploadMulterModule, BackupsModule],
  controllers: [DatabasesController],
  providers: [DatabasesService],
})
export class DatabasesModule {}
