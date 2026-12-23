import { Body, Controller, Get, Header, HttpCode, Module, Param, ParseUUIDPipe, Post, Request } from '@nestjs/common';
import { IsIn, IsOptional, IsUUID, Matches } from 'class-validator';
import { Auth } from '../auth/decorators/auth.decorator';
import { Public } from '../common/decorators/public.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { TripsModule } from '../trips/trips.module';
import { MessagingModule } from '../messaging/messaging.module';
import { GuestDelivery } from './guest-delivery';
import { GuestAccess, GuestSessionThrottle } from './guest-access';
import { actions, GuestAction, GuestRides } from './guest-rides.service';

class Invitation {
  @IsUUID('4') invitation: string;
}
class Code extends Invitation {
  @Matches(/^[0-9]{6}$/) code: string;
}
class Session {
  @Matches(/^[a-f0-9]{64}$/) session: string;
}
class Action implements GuestAction {
  @IsIn(actions) action: GuestAction['action'];
  @IsUUID() requestId: string;
  @IsOptional() @IsUUID() quoteId?: string;
}
class WebAction extends Action {
  @Matches(/^[a-f0-9]{64}$/) session: string;
}
type Member = { user: { userId: string } };

@Controller('guest-rides')
export class GuestController {
  constructor(
    private readonly access: GuestAccess,
    private readonly rides: GuestRides,
    private readonly delivery: GuestDelivery,
  ) {}

  @Get('capabilities') @Auth() @Header('Cache-Control', 'no-store')
  capabilities() {
    return { canCreate: this.delivery.enabled };
  }

  @Post('code') @Public() @HttpCode(200) @SensitiveThrottle(6, 60000) @Header('Cache-Control', 'no-store')
  code(@Body() body: Invitation) { return this.access.sendCode(body.invitation); }

  @Post('verify') @Public() @HttpCode(200) @SensitiveThrottle(10, 60000) @Header('Cache-Control', 'no-store')
  verify(@Body() body: Code) { return this.access.verify(body.invitation, body.code); }

  @Post('view') @Public() @HttpCode(200) @GuestSessionThrottle(60) @Header('Cache-Control', 'no-store')
  async view(@Body() body: Session) {
    return this.rides.read(await this.access.fromSession(body.session));
  }

  @Post('act') @Public() @HttpCode(200) @GuestSessionThrottle(20) @Header('Cache-Control', 'no-store')
  async act(@Body() body: WebAction) {
    return this.rides.act(await this.access.fromSession(body.session), body);
  }

  @Post('sync') @Auth() @HttpCode(200) @SensitiveThrottle(12, 60000) @Header('Cache-Control', 'no-store')
  sync(@Request() req: Member) { return this.rides.sync(req.user.userId); }

  @Get('mine/:id') @Auth() @SensitiveThrottle(60, 60000) @Header('Cache-Control', 'no-store')
  mine(@Request() req: Member, @Param('id', ParseUUIDPipe) id: string) {
    return this.rides.read(id, req.user.userId);
  }

  @Post('mine/:id') @Auth() @HttpCode(200) @SensitiveThrottle(20, 60000) @Header('Cache-Control', 'no-store')
  update(@Request() req: Member, @Param('id', ParseUUIDPipe) id: string, @Body() body: Action) {
    return this.rides.act(id, body, req.user.userId);
  }
}

@Module({
  imports: [TripsModule, MessagingModule],
  controllers: [GuestController],
  providers: [GuestAccess, GuestRides, GuestDelivery],
})
export class GuestRidesModule {}
