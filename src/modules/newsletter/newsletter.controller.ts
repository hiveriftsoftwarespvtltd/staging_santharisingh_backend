import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, MinLength } from 'class-validator';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { MailerService } from '../../common/services/mailer.service';

class SubscribeDto {
  @IsEmail()
  email!: string;
}

class ContactInquiryDto {
  @IsString() @MinLength(2) name!: string;
  @IsEmail() email!: string;
  @IsOptional() @IsString() phone?: string;
  @IsString() @MinLength(5) message!: string;
}

@ApiTags('Newsletter & Contact')
@Controller()
export class NewsletterController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: MailerService,
  ) {}

  @Post('newsletter/subscribe')
  @ApiOperation({ summary: 'Subscribe to Himalibuti journal and harvest batch updates' })
  async subscribe(@Body() dto: SubscribeDto) {
    const email = dto.email.toLowerCase().trim();
    await this.prisma.newsletterSubscriber.upsert({
      where: { email },
      update: { isActive: true },
      create: { email },
    });
    void this.mailer.sendNewsletterWelcome(email);
    return { subscribed: true, email };
  }

  @Post('contact')
  @ApiOperation({ summary: 'Send customer inquiry via configured SMTP mailer' })
  async sendContact(@Body() dto: ContactInquiryDto) {
    const res = await this.mailer.sendContactInquiry(dto);
    return { submitted: true, ...res };
  }

  @Get('admin/newsletter')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List newsletter subscribers (Admin)' })
  list() {
    return this.prisma.newsletterSubscriber.findMany({ orderBy: { subscribedAt: 'desc' } });
  }
}
