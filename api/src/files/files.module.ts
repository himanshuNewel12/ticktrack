import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { FilesController } from './files.controller';
import { S3Service, uploadLimits } from './s3.service';

@Module({
  imports: [MulterModule.registerAsync({ useFactory: () => ({ limits: uploadLimits() }) })],
  controllers: [FilesController],
  providers: [S3Service],
  exports: [S3Service],
})
export class FilesModule {}
