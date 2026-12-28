import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { DataSource, EntityManager } from 'typeorm';
import { Auth } from '../auth/decorators/auth.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { UserRole } from '../users/entities/user.entity';
import { assertActiveSuperAdmin } from '../users/privileged-admin.policy';
import { BACK_OFFICE_USER_ROLES } from '../users/user-role.policy';

type Actor = { user: { userId: string } };
class Team {
  @IsString() @MaxLength(100) @Matches(/\S/) name: string;
  @IsUUID() leadId: string;
}
class TeamUpdate extends Team {
  @IsInt() @Min(1) revision: number;
  @IsIn(['ACTIVE', 'ARCHIVED']) status: 'ACTIVE' | 'ARCHIVED';
}
class Assignment {
  @IsUUID() userId: string;
  @IsString() @MaxLength(100) @Matches(/\S/) position: string;
  @IsInt() @Min(1) revision: number;
  @IsIn(['ACTIVE', 'REMOVED']) status: 'ACTIVE' | 'REMOVED';
}
class Page {
  @IsOptional() @IsInt() @Min(1) @Max(2147483647) before?: number;
}

type AdminIdentity = NonNullable<Parameters<typeof assertActiveSuperAdmin>[0]>;
type TeamRow = {
  id: string;
  name: string;
  status: TeamUpdate['status'];
  leadId: string | null;
  revision: number;
};
type MemberRow = Omit<Assignment, 'revision'> & { name: string | null };
type TeamEvent = {
  revision: number;
  kind: 'TEAM' | 'MEMBER';
  label: string;
  status: TeamUpdate['status'] | Assignment['status'];
  createdAt: Date;
  person: string | null;
  author: string | null;
  actor: string | null;
  userId: string | null;
};

const eligible = `"deletedAt" IS NULL AND "isActive" AND status='active' AND role::text=ANY($1::text[])`;
const name = (alias: string) =>
  `NULLIF(trim(concat_ws(' ',${alias}."firstName",${alias}."lastName")),'')`;

// An assignment only describes the work performed. It never changes the application's ACL.
@UseGuards(RolesGuard)
@Auth()
@Roles(UserRole.SUPER_ADMIN)
@Controller('partners/admin/internal-teams')
@SensitiveThrottle(60, 60000)
export class InternalTeamsController {
  constructor(private readonly db: DataSource) {}

  private async check(manager: EntityManager, actor: string) {
    const [user] = await manager.query<AdminIdentity[]>(
      `SELECT role,status,"isActive","passwordChangeRequired" FROM users
      WHERE id=$1 AND "deletedAt" IS NULL FOR SHARE`,
      [actor],
    );
    assertActiveSuperAdmin(user);
  }
  private async requireStaff(manager: EntityManager, userId: string) {
    const [person] = await manager.query<{ id: string }[]>(
      `SELECT id FROM users WHERE ${eligible} AND id=$2 FOR SHARE`,
      [BACK_OFFICE_USER_ROLES, userId],
    );
    if (!person)
      throw new ForbiddenException('Choisissez un compte interne actif.');
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@Request() req: Actor) {
    return this.db.transaction(async (manager) => {
      await this.check(manager, req.user.userId);
      const staff = await manager.query<{ id: string; name: string | null }[]>(
        `SELECT id,${name('u')} AS name FROM users u WHERE ${eligible} ORDER BY name,id`,
        [BACK_OFFICE_USER_ROLES],
      );
      const teams = await manager.query<TeamRow[]>(
        'SELECT id,name,status,"leadId",revision FROM internal_teams ORDER BY name',
      );
      return { staff, teams };
    });
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  async detail(
    @Request() req: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: Page,
  ) {
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      await this.check(manager, req.user.userId);
      const [team] = await manager.query<{ revision: number }[]>(
        'SELECT revision FROM internal_teams WHERE id=$1',
        [id],
      );
      if (!team) throw new NotFoundException('Équipe inconnue.');
      const members = await manager.query<MemberRow[]>(
        `SELECT m."userId",m.position,m.status,${name('u')} AS name
        FROM internal_team_members m JOIN users u ON u.id=m."userId" WHERE m."teamId"=$1 ORDER BY name,m."userId"`,
        [id],
      );
      const events = await manager.query<TeamEvent[]>(
        `SELECT e.revision,e.kind,e.label,e.status,e."createdAt",${name('u')} AS person,
        ${name('a')} AS author,e.actor,e."userId" FROM internal_team_events e
        LEFT JOIN users u ON u.id=e."userId" LEFT JOIN users a ON a.id=e.actor
        WHERE e."teamId"=$1 AND ($2::int IS NULL OR e.revision<$2)
        ORDER BY e.revision DESC LIMIT 26`,
        [id, q.before ?? null],
      );
      return {
        revision: team.revision,
        members,
        events: events.slice(0, 25),
        hasMore: events.length > 25,
      };
    });
  }

  @Post()
  create(@Request() req: Actor, @Body() dto: Team) {
    return this.commit(req.user.userId, null, dto);
  }

  @Put(':id')
  edit(
    @Request() req: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TeamUpdate,
  ) {
    return this.commit(req.user.userId, id, dto);
  }

  @Put(':id/assignments')
  assign(
    @Request() req: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: Assignment,
  ) {
    return this.commit(req.user.userId, id, dto);
  }

  private async commit(
    actor: string,
    id: string | null,
    dto: Team | TeamUpdate | Assignment,
  ) {
    try {
      return await this.db.transaction(async (manager) => {
        await this.check(manager, actor);
        const membership = 'userId' in dto;
        const user = membership ? dto.userId : dto.leadId;
        const label = membership ? dto.position.trim() : dto.name.trim();
        const status = 'status' in dto ? dto.status : 'ACTIVE';
        if (status === 'ACTIVE') await this.requireStaff(manager, user);
        if (!id) {
          const [created] = await manager.query<{ id: string }[]>(
            `INSERT INTO internal_teams(name,"leadId",status)
            VALUES ($1,$2,'ACTIVE') RETURNING id`,
            [label, user],
          );
          id = created.id;
        } else {
          const [team] = await manager.query<
            Pick<TeamRow, 'revision' | 'leadId' | 'status'>[]
          >(
            'SELECT revision,"leadId",status FROM internal_teams WHERE id=$1 FOR UPDATE',
            [id],
          );
          if (!team || !('revision' in dto) || team.revision !== dto.revision)
            throw new ConflictException('Actualisez cette équipe.');
          if (membership) {
            if (team.status !== 'ACTIVE')
              throw new ConflictException('Équipe archivée.');
            if (status === 'REMOVED') {
              if (team.leadId === user)
                throw new ConflictException(
                  'Changez le responsable avant son retrait.',
                );
              const [rows] = await manager.query<
                [{ userId: string }[], number]
              >(
                `UPDATE internal_team_members SET status='REMOVED' WHERE "teamId"=$1
                AND "userId"=$2 AND status='ACTIVE' AND position=$3 RETURNING "userId"`,
                [id, user, label],
              );
              if (!rows.length)
                throw new ConflictException(
                  'Affectation inconnue ou modifiée.',
                );
            } else {
              await manager.query(
                `INSERT INTO internal_team_members("teamId","userId",position,status) VALUES($1,$2,$3,'ACTIVE')
                ON CONFLICT("teamId","userId") DO UPDATE SET position=EXCLUDED.position,status='ACTIVE'`,
                [id, user, label],
              );
            }
            await manager.query(
              'UPDATE internal_teams SET revision=revision+1 WHERE id=$1',
              [id],
            );
          } else {
            if (status === 'ARCHIVED' && user !== team.leadId)
              await this.requireStaff(manager, user);
            await manager.query(
              `UPDATE internal_teams SET revision=revision+1,name=$2,"leadId"=$3,status=$4 WHERE id=$1`,
              [id, label, user, status],
            );
          }
        }
        if (!membership && status === 'ACTIVE') {
          // A replacement lead becomes a member. The previous lead keeps their position until reassigned.
          await manager.query(
            `INSERT INTO internal_team_members("teamId","userId",position,status)
            VALUES($1,$2,'Coordination','ACTIVE') ON CONFLICT("teamId","userId") DO UPDATE SET status='ACTIVE'`,
            [id, user],
          );
        }
        const [event] = await manager.query<
          { teamId: string; revision: number }[]
        >(
          `INSERT INTO internal_team_events("teamId",revision,actor,"userId",kind,label,status)
          SELECT id,revision,$2,$3,$4,$5,$6 FROM internal_teams WHERE id=$1 RETURNING "teamId",revision`,
          [id, actor, user, membership ? 'MEMBER' : 'TEAM', label, status],
        );
        return event;
      });
    } catch (error: unknown) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === '23505'
      )
        throw new ConflictException('Ce nom d’équipe est déjà utilisé.');
      throw error;
    }
  }
}
