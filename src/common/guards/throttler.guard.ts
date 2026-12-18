import { ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerException, ThrottlerGuard } from '@nestjs/throttler';
import { ACCOUNT_THROTTLE_KEY } from '../decorators/account-throttle.decorator';
import { loginPhone } from '../../auth/login-phone';
import { LOGIN_ACCOUNT_LIMIT, LOGIN_ACCOUNT_WINDOW_MS, loginAccountLimitKey } from '../../auth/login-account-limits';

@Injectable()
export class IpThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    const userId = req.user?.userId?.trim();
    if (userId) return `user:${userId}`;
    // req.ip is resolved by Express using only explicitly trusted proxy addresses.
    return `ip:${req.ip || req.socket?.remoteAddress || req.connection?.remoteAddress || 'unknown'}`;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    await super.canActivate(context);
    if (this.reflector.getAllAndOverride<boolean>(ACCOUNT_THROTTLE_KEY,
      [context.getHandler(), context.getClass()])) {
      const { req, res } = this.getRequestResponse(context);
      // Guards precede ValidationPipe. Validate the raw type here and use the
      // same canonical identity as authentication, across every login endpoint.
      const phone = loginPhone(req.body?.phone);
      if (phone) {
        // The shared progressive failure gate remains active in AuthService.
        // Raw requests must not impose a 24-hour account lock on a victim.
        const count = await this.storageService.increment(loginAccountLimitKey(phone), LOGIN_ACCOUNT_WINDOW_MS);
        if (count.totalHits > LOGIN_ACCOUNT_LIMIT) {
          res.header('Retry-After', count.timeToExpire);
          throw new ThrottlerException('Trop de tentatives. Réessayez plus tard ou réinitialisez votre PIN.');
        }
      }
    }
    return true;
  }
}
