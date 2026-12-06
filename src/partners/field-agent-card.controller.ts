import {
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Request,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { Public } from '../common/decorators/public.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { FieldAgentCardService } from './field-agent-card.service';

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
