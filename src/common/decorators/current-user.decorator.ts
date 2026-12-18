import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export interface AuthUserPayload {
  sub: string;
  email: string;
  role: string;
  fullName: string;
  adminId?: string;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUserPayload | undefined => {
    const req = ctx.switchToHttp().getRequest();
    return req.user as AuthUserPayload | undefined;
  },
);
