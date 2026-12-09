import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { IsString, Length, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { Auth } from '../auth/decorators/auth.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { UserRole } from '../users/entities/user.entity';
import { AdminWebPushService } from './admin-web-push.service';
class PushKeys {
  @IsString() @Length(87, 87) p256dh: string;
  @IsString() @Length(22, 22) auth: string;
}
class PushEndpoint {
  @IsString() @Length(1, 2048) endpoint: string;
}
class PushSubscription extends PushEndpoint {
  @ValidateNested() @Type(() => PushKeys) keys: PushKeys;
}

@Controller('admin/web-push')
@UseGuards(RolesGuard)
@Auth()
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
export class AdminWebPushController {
  constructor(private readonly push: AdminWebPushService) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  settings() {
    return this.push.settings();
  }
  @Post()
  @SensitiveThrottle(20, 60000)
  subscribe(@Request() req, @Body() body: PushSubscription) {
    return this.push.subscribe(req.user.userId, body);
  }
  @Delete()
  @SensitiveThrottle(20, 60000)
  unsubscribe(@Request() req, @Body() body: PushEndpoint) {
    return this.push.unsubscribe(req.user.userId, body.endpoint);
  }
}
