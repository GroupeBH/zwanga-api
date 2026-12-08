import { Body, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Put, Request, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { Auth } from '../auth/decorators/auth.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { Public } from '../common/decorators/public.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { IMAGE_UPLOAD_OPTIONS } from '../common/image-upload-policy';
import { UserRole } from './entities/user.entity';
import { SaveDriverCardDto } from './driver-card.dto';
import { DriverCardService } from './driver-card.service';

@Controller('users/me/professional-card')
@Auth()
export class DriverCardController {
  constructor(private readonly cards: DriverCardService) {}
  @Get() @Header('Cache-Control', 'private, no-store')
  mine(@Request() req: { user: { userId: string } }) { return this.cards.read(req.user.userId); }
}

@Controller('admin/users/:userId/professional-card')
@UseGuards(RolesGuard)
@Auth()
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@SensitiveThrottle(30, 60000)
export class AdminDriverCardController {
  constructor(private readonly cards: DriverCardService) {}
  @Get() @Header('Cache-Control', 'private, no-store')
  read(@Param('userId', ParseUUIDPipe) userId: string) { return this.cards.read(userId); }
  @Put() @UseInterceptors(FileInterceptor('photo', IMAGE_UPLOAD_OPTIONS))
  save(@Request() req: { user: { userId: string } }, @Param('userId', ParseUUIDPipe) userId: string, @Body() dto: SaveDriverCardDto, @UploadedFile() photo?: Express.Multer.File) {
    return this.cards.save(req.user.userId, userId, dto, photo);
  }
}

const escape = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!));
@Controller('public/professional-cards')
@Public()
@SensitiveThrottle(30, 60000)
export class PublicProfessionalCardController {
  constructor(private readonly cards: DriverCardService) {}
  @Get(':cardId') @Header('Cache-Control', 'no-store') @Header('X-Robots-Tag', 'noindex, nofollow, noarchive')
  async verify(@Param('cardId', ParseUUIDPipe) id: string, @Headers('accept') accept: string | undefined, @Res({ passthrough: true }) response: Response) {
    const card = await this.cards.verify(id);
    if (!accept?.includes('text/html')) return card;
    response.type('html');
    return `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Chauffeur · Zwanga</title><body style="margin:0;background:#f7f5f2;font-family:system-ui;color:#211b17"><main style="max-width:360px;margin:40px auto;background:white;border-radius:24px;overflow:hidden;text-align:center;box-shadow:0 8px 30px #0001"><header style="background:#17120f;color:white;padding:24px;border-bottom:5px solid #ff6418"><strong>Zwanga</strong><h1>Chauffeur</h1></header><section style="padding:28px">${card.photoUrl ? `<img src="${escape(card.photoUrl)}" alt="Photo du chauffeur" style="width:150px;height:150px;object-fit:cover;border-radius:18px">` : '<p>Photo indisponible</p>'}<h2>${escape(card.firstName)} ${escape(card.lastNameInitial)}</h2><p>Carte active, délivrée par l’administration Zwanga.</p><p>Comparez la photo avec la personne qui vous présente cette carte.</p></section></main></body></html>`;
  }
}
