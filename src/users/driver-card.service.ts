import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { FileUploadService } from '../common/services/file-upload.service';
import { publicPhotoUrl } from './public-driver/public-driver.model';
import { SaveDriverCardDto } from './driver-card.dto';

type CardRow = { id: string | null; userId: string; role: string; userStatus: string; isActive: boolean; firstName: string | null; lastName: string | null; photo: string | null; status: 'DRAFT' | 'ACTIVE' | 'REVOKED' | null; createdAt: Date | null; updatedAt: Date | null };
const query = (where: string) => `SELECT c.id,u.id AS "userId",u.role,u.status AS "userStatus",u."isActive",
  c."firstName",c."lastName",c.photo,c.status,c."createdAt",c."updatedAt"
  FROM users u LEFT JOIN driver_professional_cards c ON c."userId"=u.id WHERE ${where}`;
const accountActive = (row: CardRow) => row.isActive && ['active', 'pending_kyc'].includes(row.userStatus);
const valid = (row: CardRow) => row.role === 'driver' && accountActive(row) && row.status === 'ACTIVE' && Boolean(row.photo && row.firstName?.trim() && row.lastName?.trim());

@Injectable()
export class DriverCardService {
  constructor(private readonly db: DataSource, private readonly files: FileUploadService) {}
  private async row(userId: string): Promise<CardRow> {
    const [row] = await this.db.query<CardRow[]>(query('u.id=$1'), [userId]);
    if (!row) throw new NotFoundException('Utilisateur introuvable.');
    if (row.role !== 'driver') throw new ForbiddenException('Cette carte est réservée aux chauffeurs.');
    return row;
  }
  private async photo(row: CardRow) {
    return publicPhotoUrl(await this.files.getPresignedUrlIfS3Key(row.photo).catch(() => null));
  }
  private async view(row: CardRow) {
    return { cardId: valid(row) ? row.id : null, valid: valid(row), firstName: row.firstName ?? '', lastName: row.lastName ?? '',
      photoUrl: await this.photo(row), role: 'DRIVER', organization: 'Zwanga', organizationActive: true,
      accountActive: accountActive(row), eligibleRole: true, administrationManaged: true,
      issuanceStatus: row.status ?? 'DRAFT', memberSince: row.createdAt, updatedAt: row.updatedAt,
      requirements: { photo: Boolean(row.photo), names: Boolean(row.firstName?.trim() && row.lastName?.trim()) } };
  }
  async read(userId: string) { return this.view(await this.row(userId)); }
  async save(adminId: string, userId: string, dto: SaveDriverCardDto, photo?: Express.Multer.File) {
    const row = await this.row(userId);
    if (dto.status === 'ACTIVE' && !accountActive(row)) throw new BadRequestException('Le compte du chauffeur est suspendu ou désactivé.');
    const key = photo ? await this.files.saveFile(photo, 'agents-profiles', { storage: 's3' }) : row.photo;
    if (dto.status === 'ACTIVE' && !key) throw new BadRequestException('Ajoutez une photo pour activer la carte.');
    const saved = await this.db.query(`INSERT INTO driver_professional_cards ("userId","firstName","lastName",photo,status,"updatedBy")
      SELECT id,$2,$3,$4,$5::varchar,$6 FROM users WHERE id=$1 AND role='driver' AND ($5::varchar<>'ACTIVE' OR ("isActive"=true AND status IN ('active','pending_kyc')))
      ON CONFLICT ("userId") DO UPDATE SET "firstName"=EXCLUDED."firstName","lastName"=EXCLUDED."lastName",photo=EXCLUDED.photo,status=EXCLUDED.status,"updatedBy"=EXCLUDED."updatedBy","updatedAt"=now() RETURNING id`,
      [userId, dto.firstName.trim(), dto.lastName.trim(), key, dto.status, adminId]);
    if (!saved.length) throw new BadRequestException('Le compte du chauffeur a changé. Actualisez sa fiche.');
    return this.read(userId);
  }
  async verify(id: string) {
    const [row] = await this.db.query<CardRow[]>(query('c.id=$1'), [id]);
    if (!row || !valid(row)) throw new NotFoundException('Carte non valide.');
    return { firstName: row.firstName!.trim(), lastNameInitial: `${row.lastName!.trim()[0].toUpperCase()}.`, photoUrl: await this.photo(row), role: 'DRIVER', organization: 'Zwanga', memberSince: row.createdAt };
  }
}
