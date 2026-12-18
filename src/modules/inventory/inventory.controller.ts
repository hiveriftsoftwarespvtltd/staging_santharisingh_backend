import { Body, Controller, Get, Param, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, Min } from 'class-validator';
import { UserRole } from '@prisma/client';
import { InventoryService } from './inventory.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { AuthUserPayload, CurrentUser } from '../../common/decorators/current-user.decorator';

class AdjustInventoryDto {
  @IsInt() @Min(0) stockQuantity!: number;
  @IsOptional() @IsInt() @Min(0) lowStockThreshold?: number;
  @IsOptional() @IsBoolean() allowBackorder?: boolean;
}

@ApiTags('Inventory')
@Controller('admin/inventory')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@ApiBearerAuth()
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  @Get()
  @ApiOperation({ summary: 'List inventory levels and recent stock movements (Admin)' })
  list() {
    return this.inventoryService.listAdmin();
  }

  @Patch(':variantId')
  @ApiOperation({ summary: 'Adjust variant stock quantity (Admin)' })
  adjust(
    @Param('variantId') variantId: string,
    @Body() dto: AdjustInventoryDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    return this.inventoryService.adjustAdmin(
      variantId,
      dto.stockQuantity,
      dto.lowStockThreshold,
      dto.allowBackorder,
      user.email,
    );
  }
}
