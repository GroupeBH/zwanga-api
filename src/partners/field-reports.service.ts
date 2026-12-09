import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { PartnersService } from './partners.service';
import { SaveFieldDailyReportDto } from './partners.dto';
import { AdminFieldReportQuery, fieldReportWhere } from './field-report-query';
import { fieldReportPdf } from './field-report-pdf';

/** Un rapport reste modifiable (et un jour oublié rattrapable) jusqu'à 7 jours après sa date. */
export const FIELD_REPORT_EDIT_DAYS = 7;
const AGENT_LIMIT = 60;
const ADMIN_LIMIT = 100;

export interface ReportRow {
  id: string;
  organizationId: string;
  agentId: string;
  reportDate: string;
  contactsCount: number;
  zone: string | null;
  summary: string;
  obstacles: string | null;
  revisionCount: number;
  createdAt: Date;
  updatedAt: Date;
  modifiedAt: Date | null;
  agentName?: string | null;
}

export interface RevisionRow {
  revision: number;
  contactsCount: number;
  zone: string | null;
  summary: string;
  obstacles: string | null;
  createdAt: Date;
}

// `reportDate` en texte : le pilote convertirait une date SQL en minuit local.
// `modifiedAt` couvre aussi les rapports antérieurs à l'historique, modifiés avant la migration.
const COLUMNS = `r.id,r."organizationId",r."agentId",to_char(r."reportDate",'YYYY-MM-DD') AS "reportDate",
  r."contactsCount",r.zone,r.summary,r.obstacles,r."revisionCount",r."createdAt",r."updatedAt",
  CASE WHEN r."revisionCount">1 OR r."updatedAt">r."createdAt"+interval '1 minute' THEN r."updatedAt" END AS "modifiedAt"`;
const SELECT = `SELECT ${COLUMNS} FROM partner_field_daily_reports r`;
const ADMIN_FROM = `FROM partner_field_daily_reports r LEFT JOIN users agent ON agent.id=r."agentId"`;
const ADMIN_SELECT = `SELECT ${COLUMNS},NULLIF(trim(concat_ws(' ',agent."firstName",agent."lastName")),'') AS "agentName" ${ADMIN_FROM}`;

export function kinshasaDay(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Kinshasa',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

@Injectable()
export class FieldReportsService {
  constructor(
    private readonly db: DataSource,
    private readonly partners: PartnersService,
  ) {}

  /** Ce que voit l'agent (et son équipe) : la dernière version et sa date de modification, jamais l'historique. */
  private view(row: ReportRow) {
    return {
      id: row.id,
      organizationId: row.organizationId,
      agentId: row.agentId,
      reportDate: row.reportDate,
      contactsCount: row.contactsCount,
      zone: row.zone,
      summary: row.summary,
      obstacles: row.obstacles,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      modifiedAt: row.modifiedAt,
      editableUntil: addDays(row.reportDate, FIELD_REPORT_EDIT_DAYS),
    };
  }

  private adminView(row: ReportRow) {
    return { ...this.view(row), revisionCount: row.revisionCount, agentName: row.agentName ?? null };
  }

  async list(userId: string, organizationId: string) {
    const member = await this.partners.fieldMember(userId, organizationId);
    const own: ReportRow[] = await this.db.query(
      `${SELECT} WHERE r."organizationId"=$1 AND r."agentId"=$2 ORDER BY r."reportDate" DESC LIMIT ${AGENT_LIMIT}`,
      [organizationId, userId],
    );
    if (member.role === 'FIELD_AGENT')
      return { items: own.map((row) => this.view(row)) };
    // Responsables : l'équipe, sans que ses rapports n'évincent les leurs.
    const team: ReportRow[] = await this.db.query(
      `${SELECT} WHERE r."organizationId"=$1 AND r."agentId"<>$2 ORDER BY r."reportDate" DESC LIMIT ${AGENT_LIMIT}`,
      [organizationId, userId],
    );
    const items = [...own, ...team].sort(
      (a, b) =>
        b.reportDate.localeCompare(a.reportDate) ||
        b.updatedAt.getTime() - a.updatedAt.getTime(),
    );
    return { items: items.map((row) => this.view(row)) };
  }

  async save(
    userId: string,
    organizationId: string,
    dto: SaveFieldDailyReportDto,
  ) {
    await this.partners.fieldMember(userId, organizationId, true);
    const date = new Date(`${dto.reportDate}T00:00:00.000Z`);
    const today = kinshasaDay();
    if (
      !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== dto.reportDate ||
      dto.reportDate > today
    )
      throw new BadRequestException('Date de rapport invalide');
    if (addDays(dto.reportDate, FIELD_REPORT_EDIT_DAYS) < today)
      throw new ConflictException(
        `Le délai de ${FIELD_REPORT_EDIT_DAYS} jours pour ce rapport est dépassé : il ne peut plus être envoyé ni modifié.`,
      );
    const content = {
      contactsCount: dto.contactsCount,
      zone: dto.zone?.trim() || null,
      summary: dto.summary.trim(),
      obstacles: dto.obstacles?.trim() || null,
    };
    if (content.summary.length < 10)
      throw new BadRequestException('Résumé trop court');
    const row = await this.db.transaction(async (m) => {
      // Un seul enregistrement à la fois par agent et par jour : les versions se suivent sans trou.
      await m.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        `field-report:${organizationId}:${userId}:${dto.reportDate}`,
      ]);
      const [current]: ReportRow[] = await m.query(
        `${SELECT} WHERE r."organizationId"=$1 AND r."agentId"=$2 AND r."reportDate"=$3 FOR UPDATE`,
        [organizationId, userId, dto.reportDate],
      );
      if (!current) {
        const [{ id }]: { id: string }[] = await m.query(
          `INSERT INTO partner_field_daily_reports ("organizationId","agentId","reportDate","contactsCount",zone,summary,obstacles)
          VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [
            organizationId,
            userId,
            dto.reportDate,
            content.contactsCount,
            content.zone,
            content.summary,
            content.obstacles,
          ],
        );
        await this.addRevision(m, id, 1, content);
        return this.read(m, id);
      }
      const unchanged =
        current.contactsCount === content.contactsCount &&
        current.zone === content.zone &&
        current.summary === content.summary &&
        current.obstacles === content.obstacles;
      if (unchanged) return current;
      // Ligne verrouillée ci-dessus : le numéro suivant ne peut pas être pris entre-temps.
      const revision = current.revisionCount + 1;
      await m.query(
        `UPDATE partner_field_daily_reports SET "contactsCount"=$2,zone=$3,summary=$4,obstacles=$5,"revisionCount"=$6,"updatedAt"=now() WHERE id=$1`,
        [
          current.id,
          content.contactsCount,
          content.zone,
          content.summary,
          content.obstacles,
          revision,
        ],
      );
      await this.addRevision(m, current.id, revision, content);
      return this.read(m, current.id);
    });
    return this.view(row);
  }

  private async addRevision(
    m: EntityManager,
    reportId: string,
    revision: number,
    content: Pick<
      RevisionRow,
      'contactsCount' | 'zone' | 'summary' | 'obstacles'
    >,
  ) {
    await m.query(
      `INSERT INTO partner_field_report_revisions ("reportId",revision,"contactsCount",zone,summary,obstacles) VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        reportId,
        revision,
        content.contactsCount,
        content.zone,
        content.summary,
        content.obstacles,
      ],
    );
  }

  private async read(m: EntityManager, id: string): Promise<ReportRow> {
    const [row]: ReportRow[] = await m.query(`${SELECT} WHERE r.id=$1`, [id]);
    return row;
  }

  private async fieldOrganization(organizationId: string) {
    const [organization]: { id: string }[] = await this.db.query(
      `SELECT id FROM partner_organizations WHERE id=$1 AND "partnerTypes" @> '[{"type":"FIELD_MARKETING"}]'`,
      [organizationId],
    );
    if (!organization) throw new NotFoundException('Équipe terrain inconnue');
  }

  async adminList(organizationId: string, query: AdminFieldReportQuery = {}) {
    const where = fieldReportWhere(organizationId, query);
    const page = query.page ?? 1, limit = query.limit ?? ADMIN_LIMIT;
    await this.fieldOrganization(organizationId);
    const rows: ReportRow[] = await this.db.query(
      `${ADMIN_SELECT} WHERE ${where.sql} ORDER BY r."createdAt" DESC,r.id DESC LIMIT $${where.values.length + 1} OFFSET $${where.values.length + 2}`,
      [...where.values, limit, (page - 1) * limit],
    );
    const [{ total }]: { total: number }[] = await this.db.query(
      `SELECT count(*)::int AS total ${ADMIN_FROM} WHERE ${where.sql}`, where.values);
    return { items: rows.map((row) => this.adminView(row)), total, page, limit };
  }

  async adminPdf(organizationId: string, reportId: string): Promise<Buffer> {
    await this.fieldOrganization(organizationId);
    const [report]: ReportRow[] = await this.db.query(
      `${ADMIN_SELECT} WHERE r.id=$1 AND r."organizationId"=$2`, [reportId, organizationId]);
    if (!report) throw new NotFoundException('Rapport inconnu');
    return fieldReportPdf(report);
  }

  /** Toutes les versions d'un rapport, de la plus récente à la plus ancienne. */
  async adminRevisions(organizationId: string, reportId: string) {
    await this.fieldOrganization(organizationId);
    const [report]: ReportRow[] = await this.db.query(
      `${SELECT} WHERE r.id=$1 AND r."organizationId"=$2`,
      [reportId, organizationId],
    );
    if (!report) throw new NotFoundException('Rapport inconnu');
    const items: RevisionRow[] = await this.db.query(
      `SELECT revision,"contactsCount",zone,summary,obstacles,"createdAt"
      FROM partner_field_report_revisions WHERE "reportId"=$1 ORDER BY revision DESC`,
      [reportId],
    );
    return { report: this.adminView(report), items };
  }
}
