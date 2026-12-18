import {
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { UserRole } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../common/services/audit.service';
import { sanitizePlainText } from '../../common/utils/sanitize.util';
import { LoginDto, RegisterDto } from './dto/auth.dto';

function parseTtlMs(ttl: string | undefined, fallbackDays = 7): number {
  if (!ttl) return fallbackDays * 24 * 60 * 60 * 1000;
  const m = ttl.trim().match(/^(\d+)([smhd])$/i);
  if (!m) return fallbackDays * 24 * 60 * 60 * 1000;
  const num = Number(m[1]);
  const unit = m[2].toLowerCase();
  if (unit === 's') return num * 1000;
  if (unit === 'm') return num * 60 * 1000;
  if (unit === 'h') return num * 60 * 60 * 1000;
  return num * 24 * 60 * 60 * 1000;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
  ) {}

  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  private async issueTokens(
    user: { id: string; email: string; role: UserRole; fullName: string },
    meta?: { ipAddress?: string; userAgent?: string },
  ) {
    const payload = { sub: user.id, email: user.email, role: user.role };
    const secret =
      this.config.get<string>('JWT_SECRET') || this.config.get<string>('JWT_ACCESS_SECRET');
    const accessTtl =
      this.config.get<string>('ACCESS_TOKEN_TTL') ||
      this.config.get<string>('JWT_ACCESS_EXPIRES_IN') ||
      '30d';
    const refreshTtl =
      this.config.get<string>('REFRESH_TOKEN_TTL') ||
      this.config.get<string>('JWT_REFRESH_EXPIRES_IN') ||
      '7d';

    const accessToken = await this.jwt.signAsync(payload, {
      secret,
      expiresIn: accessTtl,
    });

    const rawRefresh = crypto.randomBytes(48).toString('hex');
    const tokenHash = this.hashToken(rawRefresh);
    const expiresAt = new Date(Date.now() + parseTtlMs(refreshTtl, 7));

    const stored = await this.prisma.refreshToken.create({
      data: {
        tokenHash,
        userId: user.id,
        expiresAt,
        revokedAt: null,
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      },
    });

    return {
      accessToken,
      refreshToken: rawRefresh,
      refreshTokenId: stored.id,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
      },
    };
  }

  async register(dto: RegisterDto, meta?: { ipAddress?: string; userAgent?: string }) {
    const email = dto.email.toLowerCase().trim();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new ConflictException('An account with this email already exists.');
    }
    const passwordHash = await bcrypt.hash(dto.password, 12);
    const user = await this.prisma.user.create({
      data: {
        email,
        passwordHash,
        fullName: sanitizePlainText(dto.fullName),
        phone: dto.phone ? sanitizePlainText(dto.phone) : null,
        role: UserRole.CUSTOMER,
        deletedAt: null,
      },
    });
    return this.issueTokens(user, meta);
  }

  async login(
    dto: LoginDto,
    requireAdmin = false,
    meta?: { ipAddress?: string; userAgent?: string },
  ) {
    const email = dto.email.toLowerCase().trim();
    const user = await this.prisma.user.findUnique({
      where: { email },
    });
    if (!user || !user.isActive || user.deletedAt) {
      throw new UnauthorizedException('Invalid email or password.');
    }
    const valid = await bcrypt.compare(dto.password, user.passwordHash);
    if (!valid) {
      throw new UnauthorizedException('Invalid email or password.');
    }
    if (requireAdmin && user.role !== UserRole.ADMIN && user.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Admin privileges required.');
    }

    if (user.adminProfile) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          adminProfile: {
            title: user.adminProfile.title,
            permissions: user.adminProfile.permissions as any,
            lastLoginAt: new Date(),
          },
        },
      });
      await this.audit.log({
        adminId: user.id,
        actorEmail: user.email,
        action: 'ADMIN_LOGIN',
        entityType: 'Admin',
        entityId: user.id,
        ipAddress: meta?.ipAddress,
      });
    }

    return this.issueTokens(user, meta);
  }

  async refresh(rawRefreshToken: string, meta?: { ipAddress?: string; userAgent?: string }) {
    const tokenHash = this.hashToken(rawRefreshToken);
    const existing = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (!existing) {
      throw new UnauthorizedException('Invalid refresh token.');
    }

    if (existing.revokedAt) {
      await this.prisma.refreshToken.updateMany({
        where: {
        userId: existing.userId,
        OR: [{ revokedAt: null }, { revokedAt: { isSet: false } }],
      },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException('Refresh token reuse detected. Please log in again.');
    }

    if (existing.expiresAt < new Date()) {
      throw new UnauthorizedException('Refresh token expired.');
    }

    if (!existing.user.isActive || existing.user.deletedAt) {
      throw new UnauthorizedException('Account is inactive.');
    }

    const nextTokens = await this.issueTokens(existing.user, meta);
    await this.prisma.refreshToken.update({
      where: { id: existing.id },
      data: {
        revokedAt: new Date(),
        replacedByTokenId: nextTokens.refreshTokenId,
      },
    });

    return nextTokens;
  }

  async logout(rawRefreshToken: string) {
    const tokenHash = this.hashToken(rawRefreshToken);
    await this.prisma.refreshToken.updateMany({
      where: {
        tokenHash,
        OR: [{ revokedAt: null }, { revokedAt: { isSet: false } }],
      },
      data: { revokedAt: new Date() },
    });
    return { success: true };
  }
}
