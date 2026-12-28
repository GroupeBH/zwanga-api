import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { Auth } from '../auth/decorators/auth.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { UserRole } from '../users/entities/user.entity';
import { PersonalDocumentsService } from './personal-documents.service';
import {
  DraftInput,
  EditVersion,
  NewVersion,
  Revision,
  IssueInput,
  ConfirmIssue,
  AcceptInput,
  DocumentPage,
} from './personal-documents.dto';

type Session = { user: { userId: string } };
const privateResponse = () => Header('Cache-Control', 'private, no-store');
const orgParam = () => Param('org', new ParseUUIDPipe({ optional: true }));

@Controller('pro-services/admin/document-models')
@UseGuards(RolesGuard)
@Auth()
@Roles(UserRole.SUPER_ADMIN)
@SensitiveThrottle(40, 60000)
export class DocumentModelsController {
  constructor(private readonly docs: PersonalDocumentsService) {}

  @Get()
  @privateResponse()
  list(@Query() q: DocumentPage) {
    return this.docs.list(Number(q.page ?? 0));
  }

  @Get(':id')
  @privateResponse()
  history(@Param('id', ParseUUIDPipe) id: string, @Query() q: DocumentPage) {
    return this.docs.history(id, Number(q.page ?? 0));
  }

  @Post('preview')
  @privateResponse()
  preview(@Body() input: DraftInput) {
    return this.docs.preview(input);
  }

  @Post()
  create(@Request() req: Session, @Body() input: NewVersion) {
    return this.docs.save(req.user.userId, input);
  }

  @Put(':id')
  edit(
    @Request() req: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: EditVersion,
  ) {
    return this.docs.save(req.user.userId, input, id);
  }

  @Post(':id/publish')
  publish(
    @Request() req: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: Revision,
  ) {
    return this.docs.transition(req.user.userId, id, input.revision, true);
  }

  @Post(':id/archive')
  archive(
    @Request() req: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: Revision,
  ) {
    return this.docs.transition(req.user.userId, id, input.revision, false);
  }

  @Post(':id/resolve')
  @privateResponse()
  resolve(
    @Request() req: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: IssueInput,
  ) {
    return this.docs.issue(req.user.userId, id, input);
  }

  @Post(':id/issue')
  issue(
    @Request() req: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: ConfirmIssue,
  ) {
    return this.docs.issue(req.user.userId, id, input, input.proof ?? '');
  }

  @Get('recipient/:id/options')
  @privateResponse()
  options(@Param('id', ParseUUIDPipe) id: string) {
    return this.docs.options(id);
  }

  @Get('issued/:id/pdf')
  @privateResponse()
  download(@Request() req: Session, @Param('id', ParseUUIDPipe) id: string) {
    return this.docs.download(req.user.userId, id, undefined, true);
  }
}

@Controller([
  'pro-services/mine/documents',
  'partners/organizations/:org/documents',
])
@Auth()
@SensitiveThrottle(40, 60000)
export class MyDocumentsController {
  constructor(private readonly docs: PersonalDocumentsService) {}

  @Get()
  @privateResponse()
  mine(
    @Request() req: Session,
    @Query() q: DocumentPage,
    @orgParam() org?: string,
  ) {
    return this.docs.mine(req.user.userId, Number(q.page ?? 0), org);
  }

  @Post(':id/open')
  @privateResponse()
  open(
    @Request() req: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @orgParam() org?: string,
  ) {
    return this.docs.open(req.user.userId, id, org);
  }

  @Post(':id/accept')
  @privateResponse()
  accept(
    @Request() req: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AcceptInput,
    @orgParam() org?: string,
  ) {
    return this.docs.open(req.user.userId, id, org, dto);
  }

  @Get(':id/pdf')
  @privateResponse()
  pdf(
    @Request() req: Session,
    @Param('id', ParseUUIDPipe) id: string,
    @orgParam() org?: string,
  ) {
    return this.docs.download(req.user.userId, id, org);
  }
}
