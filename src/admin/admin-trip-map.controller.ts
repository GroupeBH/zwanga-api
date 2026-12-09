import {
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  UseGuards,
} from '@nestjs/common';
import { Auth } from '../auth/decorators/auth.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { UserRole } from '../users/entities/user.entity';
import { AdminTripMapService } from './admin-trip-map.service';

@Controller('admin/trip-map')
@UseGuards(RolesGuard)
@Auth()
@Roles(UserRole.ADMIN)
@SensitiveThrottle(30, 60000)
export class AdminTripMapController {
  constructor(private readonly maps: AdminTripMapService) {}
  @Get('ongoing')
  @Header('Cache-Control', 'private, no-store')
  ongoing() {
    return this.maps.ongoing();
  }
  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.maps.detail(id);
  }
  @Get(':id/route')
  @Header('Cache-Control', 'private, no-store')
  @SensitiveThrottle(20, 60000)
  route(@Param('id', ParseUUIDPipe) id: string) {
    return this.maps.route(id);
  }
}
