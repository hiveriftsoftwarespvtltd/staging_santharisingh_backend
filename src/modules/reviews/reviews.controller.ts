import { Body, Controller, Delete, Get, NotFoundException, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsEmail, IsEnum, IsInt, IsOptional, IsString, Max, Min, MinLength } from 'class-validator';
import { ReviewStatus, UserRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../../common/guards/optional-jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { AuthUserPayload, CurrentUser } from '../../common/decorators/current-user.decorator';
import { sanitizePlainText } from '../../common/utils/sanitize.util';
import { AuditService } from '../../common/services/audit.service';

class CreateReviewDto {
  @IsString() productSlug!: string;
  @IsString() @MinLength(2) authorName!: string;
  @IsOptional() @IsEmail() authorEmail?: string;
  @IsInt() @Min(1) @Max(5) rating!: number;
  @IsString() @MinLength(2) title!: string;
  @IsString() @MinLength(5) body!: string;
}

class ModerateReviewDto {
  @IsEnum(ReviewStatus) status!: ReviewStatus;
}

@ApiTags('Reviews')
@Controller()
export class ReviewsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get('products/:slug/reviews')
  @ApiOperation({ summary: 'Get paginated approved reviews and rating breakdown' })
  async getReviews(
    @Param('slug') slug: string,
    @Query('page') pageStr = '1',
    @Query('limit') limitStr = '5',
  ) {
    const product = await this.prisma.product.findFirst({
      where: { slug, OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
      select: { id: true },
    });
    if (!product) throw new NotFoundException('Product not found.');

    const page = Math.max(1, Number(pageStr) || 1);
    const limit = Math.min(20, Math.max(1, Number(limitStr) || 5));

    const [reviews, total, allRatings] = await Promise.all([
      this.prisma.review.findMany({
        where: { productId: product.id, status: ReviewStatus.APPROVED },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          authorName: true,
          rating: true,
          title: true,
          body: true,
          images: true,
          isVerifiedPurchase: true,
          createdAt: true,
        },
      }),
      this.prisma.review.count({
        where: { productId: product.id, status: ReviewStatus.APPROVED },
      }),
      this.prisma.review.findMany({
        where: { productId: product.id, status: ReviewStatus.APPROVED },
        select: { rating: true },
      }),
    ]);

    const histogram = [5, 4, 3, 2, 1].map((stars) => {
      const count = allRatings.filter((r) => r.rating === stars).length;
      const percentage = total > 0 ? Math.round((count / total) * 100) : 0;
      return { rating: stars, count, percentage };
    });

    const averageRating =
      total > 0
        ? Number((allRatings.reduce((acc, r) => acc + r.rating, 0) / total).toFixed(2))
        : 5.0;

    return {
      summary: {
        averageRating,
        totalReviews: total,
        verifiedCount: reviews.filter((r) => r.isVerifiedPurchase).length,
        histogram,
      },
      items: reviews,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  @Post('reviews')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Submit a new customer review (held for moderation unless verified order)' })
  async createReview(@Body() dto: CreateReviewDto, @CurrentUser() user?: AuthUserPayload) {
    const product = await this.prisma.product.findFirst({
      where: { slug: dto.productSlug, OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }] },
    });
    if (!product) throw new NotFoundException('Product not found.');

    const email = dto.authorEmail?.toLowerCase().trim() || user?.email;
    let isVerifiedPurchase = false;
    if (email) {
      const paidOrder = await this.prisma.order.findFirst({
        where: {
          customerEmail: email,
          status: { in: ['PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED'] },
          items: { some: { productId: product.id } },
        },
      });
      isVerifiedPurchase = Boolean(paidOrder);
    }

    const review = await this.prisma.review.create({
      data: {
        productId: product.id,
        userId: user?.sub ?? null,
        authorName: sanitizePlainText(dto.authorName),
        authorEmail: email ?? null,
        rating: dto.rating,
        title: sanitizePlainText(dto.title),
        body: sanitizePlainText(dto.body),
        images: [],
        isVerifiedPurchase,
        status: isVerifiedPurchase ? ReviewStatus.APPROVED : ReviewStatus.PENDING,
      },
    });

    return {
      review,
      message: isVerifiedPurchase
        ? 'Thank you! Your verified review has been published.'
        : 'Thank you! Your review has been submitted and is pending moderation.',
    };
  }

  @Get('admin/reviews')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List all reviews for moderation (Admin)' })
  listAdmin() {
    return this.prisma.review.findMany({
      orderBy: { createdAt: 'desc' },
    });
  }

  @Patch('admin/reviews/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Approve or reject a review (Admin)' })
  async moderate(
    @Param('id') id: string,
    @Body() dto: ModerateReviewDto,
    @CurrentUser() user: AuthUserPayload,
  ) {
    const updated = await this.prisma.review.update({
      where: { id },
      data: { status: dto.status },
    });
    await this.audit.log({
      adminId: user.adminId,
      actorEmail: user.email,
      action: 'MODERATE_REVIEW',
      entityType: 'Review',
      entityId: id,
      details: { status: dto.status },
    });
    return updated;
  }

  @Delete('admin/reviews/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Delete a review (Admin)' })
  remove(@Param('id') id: string) {
    return this.prisma.review.delete({ where: { id } });
  }
}
