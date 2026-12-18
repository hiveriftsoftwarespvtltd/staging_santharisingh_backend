import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, MinLength } from 'class-validator';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { AuthUserPayload, CurrentUser } from '../../common/decorators/current-user.decorator';
import { sanitizePlainText } from '../../common/utils/sanitize.util';

class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  fullName?: string;

  @IsOptional()
  @IsString()
  phone?: string;
}

@ApiTags('Users')
@Controller()
export class UsersController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('users/me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get authenticated user profile' })
  async getMe(@CurrentUser() user: AuthUserPayload) {
    return this.prisma.user.findUnique({
      where: { id: user.sub },
      select: { id: true, email: true, fullName: true, phone: true, role: true, createdAt: true },
    });
  }

  @Patch('users/me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update authenticated user profile' })
  async updateMe(@CurrentUser() user: AuthUserPayload, @Body() dto: UpdateProfileDto) {
    return this.prisma.user.update({
      where: { id: user.sub },
      data: {
        ...(dto.fullName ? { fullName: sanitizePlainText(dto.fullName) } : {}),
        ...(dto.phone !== undefined ? { phone: sanitizePlainText(dto.phone) } : {}),
      },
      select: { id: true, email: true, fullName: true, phone: true, role: true },
    });
  }

  @Get('admin/customers')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List customers for admin dashboard' })
  async listCustomers() {
    const customers = await this.prisma.user.findMany({
      where: { role: UserRole.CUSTOMER, OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
      select: {
        id: true,
        email: true,
        fullName: true,
        phone: true,
        createdAt: true,
        _count: { select: { orders: true, reviews: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return customers;
  }
}
