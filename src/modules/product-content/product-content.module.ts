import { Module } from '@nestjs/common';
import { ProductContentController } from './product-content.controller';

@Module({
  controllers: [ProductContentController],
})
export class ProductContentModule {}
