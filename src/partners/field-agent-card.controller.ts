import {
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Request,
  Body, Put, UploadedFile, UseInterceptors, UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { Public } from '../common/decorators/public.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { FieldAgentCardService } from './field-agent-card.service';
import { FileInterceptor } from '@nestjs/platform-express';
import { IMAGE_UPLOAD_OPTIONS } from '../common/image-upload-policy';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { UserRole } from '../users/entities/user.entity';
import { SaveAgentCardDto } from './field-management.dto';

@ApiTags('Partners')
@Controller('partners/admin/organizations/:id/field/agents/:agentId/card')
@UseGuards(RolesGuard)
@Auth()
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.MARKETING_MANAGER)
@SensitiveThrottle(30, 60000)
export class AdminFieldAgentCardController {
  constructor(private readonly cards: FieldAgentCardService) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  read(@Param('id', ParseUUIDPipe) id: string, @Param('agentId', ParseUUIDPipe) agentId: string) {
    return this.cards.adminRead(id, agentId);
  }
  @Put()
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @UseInterceptors(FileInterceptor('photo', IMAGE_UPLOAD_OPTIONS))
  save(@Request() req: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Param('agentId', ParseUUIDPipe) agentId: string, @Body() dto: SaveAgentCardDto, @UploadedFile() photo?: Express.Multer.File) {
    return this.cards.adminSave(req.user.userId, id, agentId, dto, photo);
  }
}

interface AuthenticatedRequest {
  user: { userId: string };
}

/** Carte d'agent terrain de l'utilisateur connecté (portail partenaire). */
@ApiTags('Partners')
@Controller('partners/organizations/:id/field/card')
@Auth()
@SensitiveThrottle(30, 60000)
export class FieldAgentCardController {
  constructor(private readonly cards: FieldAgentCardService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  mine(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.cards.mine(req.user.userId, id);
  }
}

/** Lecture du QR de la carte : n'importe qui peut vérifier qu'un agent est en règle, sans compte. */
@ApiTags('Partners')
@Controller('public/field-agents')
@Public()
@SensitiveThrottle(30, 60000)
export class PublicFieldAgentController {
  constructor(private readonly cards: FieldAgentCardService) {}

  @Get(':cardId')
  @Header('Cache-Control', 'no-store')
  @Header('X-Robots-Tag', 'noindex, nofollow, noarchive')
  verify(@Param('cardId', new ParseUUIDPipe()) cardId: string) {
    return this.cards.verify(cardId);
  }
}
