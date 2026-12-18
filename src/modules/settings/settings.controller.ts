import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsNumber, IsObject, IsOptional, IsString, Min } from 'class-validator';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { AuditService } from '../../common/services/audit.service';
import { AuthUserPayload, CurrentUser } from '../../common/decorators/current-user.decorator';

class UpdateSettingsDto {
  @IsOptional() @IsString() storeName?: string;
  @IsOptional() @IsString() supportEmail?: string;
  @IsOptional() @IsString() indiaOfficeAddress?: string;
  @IsOptional() @IsString() nepalUnitAddress?: string;
  @IsOptional() @IsString() usaOfficeAddress?: string;
  @IsOptional() @IsNumber() @Min(0) freeShippingThreshold?: number;
  @IsOptional() @IsNumber() @Min(0) panIndiaShippingFee?: number;
  @IsOptional() @IsNumber() @Min(0) internationalShippingFee?: number;
  @IsOptional() @IsBoolean() codEnabled?: boolean;
  @IsOptional() @IsNumber() @Min(0) codFee?: number;
  @IsOptional() @IsBoolean() razorpayTestMode?: boolean;
  @IsOptional() @IsObject() seoDefaults?: Record<string, unknown>;
}

@ApiTags('Settings')
@Controller()
export class SettingsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get('settings/public')
  @ApiOperation({ summary: 'Get public storefront configuration and shipping thresholds' })
  async getPublic() {
    const s = await this.prisma.adminSettings.findUnique({ where: { id: 'default' } });
    if (!s) return null;
    return {
      storeName: s.storeName,
      supportEmail: s.supportEmail,
      indiaOfficeAddress: s.indiaOfficeAddress,
      nepalUnitAddress: s.nepalUnitAddress,
      usaOfficeAddress: s.usaOfficeAddress,
      freeShippingThreshold: Number(s.freeShippingThreshold),
      panIndiaShippingFee: Number(s.panIndiaShippingFee),
      internationalShippingFee: Number(s.internationalShippingFee),
      codEnabled: s.codEnabled,
      codFee: Number(s.codFee),
      razorpayTestMode: s.razorpayTestMode,
      seoDefaults: s.seoDefaults,
    };
  }

  @Get('admin/settings')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get full store settings (Admin)' })
  getAdmin() {
    return this.prisma.adminSettings.findUnique({ where: { id: 'default' } });
  }

  @Patch('admin/settings')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update store, shipping, COD, and SEO settings (Admin)' })
  async update(@Body() dto: UpdateSettingsDto, @CurrentUser() user: AuthUserPayload) {
    const updated = await this.prisma.adminSettings.update({
      where: { id: 'default' },
      data: dto as any,
    });
    await this.audit.log({
      adminId: user.adminId,
      actorEmail: user.email,
      action: 'UPDATE_STORE_SETTINGS',
      entityType: 'AdminSettings',
      entityId: 'default',
      details: dto as any,
    });
    return updated;
  }
}
