import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') implements CanActivate {
  override handleRequest<TUser = any>(_err: any, user: any): TUser {
    return (user || null) as TUser;
  }

  override async canActivate(context: ExecutionContext): Promise<boolean> {
    try {
      await super.canActivate(context);
    } catch {
      // Allow anonymous access when no valid bearer token is provided
    }
    return true;
  }
}
