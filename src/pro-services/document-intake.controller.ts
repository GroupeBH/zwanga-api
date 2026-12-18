import {
  BadRequestException, Body, Controller, Param, ParseIntPipe, ParseUUIDPipe, Post, Put, Request,
  UploadedFiles, UseInterceptors, ValidationPipe,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { Auth } from '../auth/decorators/auth.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { UserRole } from '../users/entities/user.entity';
import { DocumentIntakeService } from './document-intake.service';
import { IntakePreviewDto, IntakePublicationDto, SignedIntakeDto, SlotDto, SlotResponseDto } from './document-intake.dto';

@Controller('pro-services')
@SensitiveThrottle(20, 60000)
export class DocumentIntakeController {
  constructor(private readonly service: DocumentIntakeService) {}
  @Put('admin/document-intake')
  @Auth() @Roles(UserRole.SUPER_ADMIN)
  publish(@Request() req, @Body() dto: IntakePublicationDto) {
    return this.service.publish(req.user.userId, dto);
  }
  @Post('mine/document-intake/preview')
  @Auth()
  preview(@Request() req, @Body() dto: IntakePreviewDto) {
    return this.service.preview(req.user.userId, dto);
  }
  @Post('mine/document-intake')
  @Auth() @SensitiveThrottle(5, 60000)
  @UseInterceptors(FilesInterceptor('files', 10, { limits: {
    files: 10, fileSize: 2 * 1024 * 1024, fields: 1, parts: 12, fieldSize: 32768,
  } }))
  async signed(@Request() req, @Body('data') data: string, @UploadedFiles() files: Express.Multer.File[]) {
    let value: unknown;
    try { value = JSON.parse(data); } catch { throw new BadRequestException('Dossier illisible.'); }
    const dto = await new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })
      .transform(value, { type: 'body', metatype: SignedIntakeDto });
    return this.service.submit(req.user.userId, dto, files);
  }
  @Post('admin/cases/:id/attachments/:index')
  @Auth() @Roles(UserRole.ADMIN)
  attachment(@Request() req, @Param('id', ParseUUIDPipe) id: string, @Param('index', ParseIntPipe) index: number, @Body('digest') digest?: string) {
    return this.service.attachment(id, req.user.userId, index, digest);
  }
  @Post('admin/cases/:id/appointment')
  @Auth() @Roles(UserRole.ADMIN)
  propose(@Request() req, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SlotDto) {
    return this.service.appointment(id, req.user.userId, dto, true);
  }
  @Post('mine/:id/appointment')
  @Auth()
  respond(@Request() req, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SlotResponseDto) {
    return this.service.appointment(id, req.user.userId, dto);
  }
}
