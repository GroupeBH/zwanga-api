import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Request,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Transform, Type } from 'class-transformer';
import {
  Equals,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { DataSource } from 'typeorm';
import sharp from 'sharp';
import { Auth } from '../auth/decorators/auth.decorator';
import { Public } from '../common/decorators/public.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { UserRole } from '../users/entities/user.entity';
import {
  IMAGE_UPLOAD_OPTIONS,
  normalizeUploadedImage,
} from '../common/image-upload-policy';

type Actor = { user: { userId: string } };
class ProfileDraft {
  @IsOptional() @IsUUID() id?: string;
  @Type(() => Number) @IsInt() @Min(0) revision: number;
  @IsString() @MaxLength(80) @Matches(/\S/) name: string;
  @IsString() @MaxLength(100) @Matches(/\S/) position: string;
  @IsString() @MaxLength(400) bio: string;
  @Type(() => Number) @IsInt() @Min(0) @Max(9999) rank: number;
  @IsOptional() @Equals('yes') removePhoto?: string;
}
type PublicProfile = Pick<ProfileDraft, 'name' | 'position' | 'bio'> & {
  photo: string | null;
};
type Draft = Pick<ProfileDraft, 'name' | 'position' | 'bio' | 'rank'> & {
  photo?: string | null;
};
type Revision = { id: string; revision: number };
type ProfileRow = Revision & {
  draft: Draft;
  publishedAt: Date | null;
  hasChanges: boolean;
};
export class Publication {
  @IsIn(['publish', 'withdraw']) action: 'publish' | 'withdraw';
  @IsInt() @Min(1) revision: number;
  // Restituer uniquement le booléen JSON explicite malgré la conversion implicite du ValidationPipe.
  @ValidateIf((o: Publication) => o.action === 'publish')
  @Transform(
    ({ obj }: { obj: unknown }) =>
      typeof obj === 'object' &&
      obj !== null &&
      'authorized' in obj &&
      obj.authorized === true,
  )
  @Equals(true)
  authorized?: boolean;
}

@Public()
@Controller('public/team')
@SensitiveThrottle(60, 60000)
export class TeamDirectoryController {
  constructor(private readonly db: DataSource) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async read() {
    // Do not forward the JSON object. Future internal fields must remain private.
    const items = await this.db.query<
      PublicProfile[]
    >(`SELECT published->>'name' AS name,
      published->>'position' AS position,published->>'bio' AS bio,published->>'photo' AS photo
      FROM public_team_profiles WHERE published IS NOT NULL
      ORDER BY (published->>'rank')::integer, published->>'name',id`);
    return { items };
  }
}

@UseGuards(RolesGuard)
@Auth()
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
@Controller('partners/admin/public-team')
export class TeamEditorController {
  constructor(private readonly db: DataSource) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list() {
    const items = await this.db.query<
      ProfileRow[]
    >(`SELECT id,draft,revision,"publishedAt",
      published IS NOT NULL AND draft IS DISTINCT FROM published AS "hasChanges"
      FROM public_team_profiles ORDER BY (draft->>'rank')::integer,draft->>'name',id`);
    return { items };
  }

  @Post()
  @SensitiveThrottle(12, 60000)
  @UseInterceptors(FileInterceptor('photo', IMAGE_UPLOAD_OPTIONS))
  async save(
    @Request() req: Actor,
    @Body() dto: ProfileDraft,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    const draft: Draft = {
      name: dto.name.trim(),
      position: dto.position.trim(),
      bio: dto.bio.trim(),
      rank: dto.rank,
      photo: dto.removePhoto === 'yes' ? null : undefined,
    };
    if (file) {
      const clean = await normalizeUploadedImage(file.buffer);
      const portrait = await sharp(clean.buffer)
        .resize(256, 256)
        .jpeg({ quality: 80 })
        .toBuffer();
      draft.photo = 'data:image/jpeg;base64,' + portrait.toString('base64');
    }
    if (!dto.id && dto.revision !== 0)
      throw new BadRequestException('Profil manquant.');
    return this.db.transaction(async (manager) => {
      const user = req.user.userId;
      // TypeORM returns [rows,count] for UPDATE and rows for INSERT.
      const [saved] = dto.id
        ? (
            await manager.query<[Revision[], number]>(
              `UPDATE public_team_profiles SET draft=draft || $1::jsonb,revision=revision+1,
            "updatedAt"=now(),"updatedBy"=$2 WHERE id=$3 AND revision=$4 RETURNING id,revision`,
              [JSON.stringify(draft), user, dto.id, dto.revision],
            )
          )[0]
        : await manager.query<Revision[]>(
            `INSERT INTO public_team_profiles(draft,"updatedBy") VALUES($1,$2) RETURNING id,revision`,
            [JSON.stringify(draft), user],
          );
      if (!saved)
        throw new ConflictException('Profil modifié. Actualisez la liste.');
      await manager.query(
        `INSERT INTO public_team_events("profileId",actor,action,revision) VALUES($1,$2,'draft',$3)`,
        [saved.id, user, saved.revision],
      );
      return saved;
    });
  }

  @Post(':id')
  @SensitiveThrottle(12, 60000)
  async publish(
    @Request() req: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: Publication,
  ) {
    return this.db.transaction(async (manager) => {
      const publishing = dto.action === 'publish';
      if (publishing && dto.authorized !== true)
        throw new BadRequestException('Autorisation requise.');
      const [rows] = await manager.query<[Revision[], number]>(
        `UPDATE public_team_profiles SET
        published=CASE WHEN $1 THEN draft ELSE NULL END,
        "publishedAt"=CASE WHEN $1 THEN now() ELSE NULL END,
        "approvedBy"=$2,revision=revision+1
        WHERE id=$3 AND revision=$4 RETURNING id,revision`,
        [publishing, req.user.userId, id, dto.revision],
      );
      if (!rows.length)
        throw new ConflictException('Profil modifié. Actualisez la liste.');
      await manager.query(
        `INSERT INTO public_team_events("profileId",actor,action,revision) VALUES($1,$2,$3,$4)`,
        [id, req.user.userId, dto.action, rows[0].revision],
      );
      return rows[0];
    });
  }
}
