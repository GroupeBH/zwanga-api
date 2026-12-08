import {
  Controller,
  Get,
  Post,
  Param,
  ParseUUIDPipe,
  ParseIntPipe,
  Request,
  Header,
  StreamableFile,
} from '@nestjs/common';
import { Auth } from '../../auth/decorators/auth.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { SensitiveThrottle } from '../../common/decorators/sensitive-throttle.decorator';
import { UserRole } from '../../users/entities/user.entity';
import { KycReviewService } from './kyc-review.service';

@Controller('admin/kyc/:kycId/review')
@Auth()
@Roles(UserRole.ADMIN)
@SensitiveThrottle(30, 60000)
export class KycReviewController {
  constructor(private readonly review: KycReviewService) {}
  @Get()
  @Header('Cache-Control', 'no-store')
  dossier(
    @Param('kycId', new ParseUUIDPipe()) id: string,
    @Request() req: { user: { userId: string } },
  ) {
    return this.review.dossier(id, req.user.userId);
  }
  @Get('files/:index')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async file(
    @Param('kycId', new ParseUUIDPipe()) id: string,
    @Param('index', new ParseIntPipe()) index: number,
    @Request() req: { user: { userId: string } },
  ) {
    return new StreamableFile(
      await this.review.file(id, index, req.user.userId),
      { type: 'image/jpeg', disposition: 'inline' },
    );
  }
  @Post('decisions/:operationId/retry')
  @Header('Cache-Control', 'no-store')
  retry(
    @Param('kycId', new ParseUUIDPipe()) id: string,
    @Param('operationId', new ParseUUIDPipe()) op: string,
    @Request() req: { user: { userId: string } },
  ) {
    return this.review.retry(id, op, req.user.userId);
  }
}
