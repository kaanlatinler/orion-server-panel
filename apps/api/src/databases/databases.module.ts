import { Module } from '@nestjs/common';
import { UploadMulterModule } from '../common/upload';
import { DatabasesController } from './databases.controller';
import { DatabasesService } from './databases.service';

@Module({
  imports: [UploadMulterModule],
  controllers: [DatabasesController],
  providers: [DatabasesService],
})
export class DatabasesModule {}
