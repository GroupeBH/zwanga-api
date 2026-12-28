import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import type {
  AcceptInput,
  DraftInput,
  EditVersion,
  IssueInput,
  NewVersion,
} from './personal-documents.dto';
import {
  personalDocumentPdf,
  renderDocument,
  samples,
} from './personal-document-render';

export type VersionRow = DraftInput & {
  id: string;
  family: string;
  version: number;
  revision: number;
  archivedAt: Date | null;
  publishedAt: Date | null;
  createdAt: Date;
  author: string;
};
export type SummaryRow = {
  id: string;
  title: string;
  version: number;
  acceptance: boolean;
  issuedAt: Date;
  openedAt: Date | null;
  acceptedAt: Date | null;
};
type Company = { displayName: string; legalName: string | null };
const meta = `d.id,v.title,v.version,v.acceptance,d."issuedAt",d."openedAt",d."acceptedAt"`;
const joined =
  'personal_documents d JOIN personal_document_versions v ON v.id=d."templateId"';
const owner = `d."recipientId"=$1 AND d."organizationId" IS NOT DISTINCT FROM $2::uuid`;
const missing = () => new NotFoundException('Document introuvable.');
const conflict = () =>
  new ConflictException('Le document a changé. Actualisez la page.');
const digest = (input: string | Buffer) =>
  createHash('sha256').update(input).digest('hex');

@Injectable()
export class PersonalDocumentsService {
  constructor(private readonly db: DataSource) {}

  private async audit(
    m: EntityManager,
    actor: string,
    event: string,
    template: string,
    document?: string,
  ) {
    await m.query(
      `INSERT INTO personal_document_events(actor,event,"templateId","documentId")
      VALUES ($1,$2,$3,$4)`,
      [actor, event, template, document ?? null],
    );
  }

  async options(id: string) {
    const vehicles = await this.db.query<
      { id: string; licensePlate: string }[]
    >(
      `SELECT id, "licensePlate" FROM vehicles
      WHERE "ownerId"=$1 AND "isActive" ORDER BY "licensePlate" LIMIT 100`,
      [id],
    );
    const organizations = await this.db.query<
      { id: string; displayName: string }[]
    >(
      `SELECT o.id,o."displayName" FROM partner_organizations o
      JOIN partner_members m ON o.id=m."organizationId" WHERE m."userId"=$1
      AND m.status='ACTIVE' AND o.status='ACTIVE' ORDER BY o."displayName" LIMIT 100`,
      [id],
    );
    return { vehicles, organizations };
  }

  async preview(input: DraftInput) {
    const rendered = renderDocument(input, samples);
    await personalDocumentPdf(rendered, 1, 'Aperçu');
    return rendered;
  }

  async list(page: number) {
    return this.db.query<Omit<VersionRow, 'author' | 'source'>[]>(
      `SELECT id,family,version,title,acceptance,revision,"publishedAt","archivedAt","createdAt"
      FROM personal_document_versions ORDER BY "createdAt" DESC,id LIMIT 25 OFFSET $1`,
      [page * 25],
    );
  }

  async history(id: string, page: number) {
    const [version] = await this.db.query<VersionRow[]>(
      'SELECT * FROM personal_document_versions WHERE id=$1',
      [id],
    );
    if (!version) throw missing();
    const documents = await this.db.query<
      (SummaryRow & { recipientId: string; organizationId: string | null })[]
    >(
      `SELECT ${meta},d."recipientId",d."organizationId" FROM ${joined}
      WHERE d."templateId"=$1 ORDER BY d."issuedAt" DESC,d.id LIMIT 25 OFFSET $2`,
      [id, page * 25],
    );
    const events = await this.db.query<
      { actor: string; at: Date; event: string; documentId: string | null }[]
    >(
      `SELECT actor,at,event,"documentId" FROM personal_document_events
      WHERE "templateId"=$1 ORDER BY id DESC LIMIT 25 OFFSET $2`,
      [id, page * 25],
    );
    return { version, documents, events };
  }

  async save(actor: string, body: EditVersion | NewVersion, id?: string) {
    if (!body.title.trim() || !body.source.trim())
      throw new BadRequestException('Renseignez le titre et le contenu.');
    return this.db.transaction(async (m) => {
      if (id && 'revision' in body) {
        const rows = await m.query<{ id: string }[]>(
          `WITH edited AS (UPDATE personal_document_versions
          SET title=$2,source=$3,acceptance=$4,revision=revision+1
          WHERE id=$1 AND "publishedAt" IS NULL AND "archivedAt" IS NULL AND revision=$5 RETURNING id)
          SELECT * FROM edited`,
          [id, body.title.trim(), body.source, body.acceptance, body.revision],
        );
        if (!rows.length) throw conflict();
      } else {
        id = randomUUID();
        let family = id;
        if ('from' in body && body.from) {
          const [previous] = await m.query<{ family: string }[]>(
            'SELECT family FROM personal_document_versions WHERE id=$1',
            [body.from],
          );
          if (!previous) throw missing();
          family = previous.family;
          await m.query(
            'SELECT id FROM personal_document_versions WHERE id=$1 FOR UPDATE',
            [family],
          );
        }
        await m.query(
          `INSERT INTO personal_document_versions(id,family,version,title,source,acceptance,author)
          SELECT $1,$2,COALESCE(max(version),0)+1,$3,$4,$5,$6 FROM personal_document_versions WHERE family=$2`,
          [id, family, body.title.trim(), body.source, body.acceptance, actor],
        );
      }
      await this.audit(m, actor, 'draft', id);
      return { id };
    });
  }

  async transition(
    actor: string,
    id: string,
    revision: number,
    publish: boolean,
  ) {
    return this.db.transaction(async (m) => {
      const [header] = await m.query<{ family: string }[]>(
        'SELECT family FROM personal_document_versions WHERE id=$1',
        [id],
      );
      if (!header) throw missing();
      await m.query(
        'SELECT id FROM personal_document_versions WHERE id=$1 FOR UPDATE',
        [header.family],
      );
      const [row] = await m.query<VersionRow[]>(
        'SELECT * FROM personal_document_versions WHERE id=$1 FOR UPDATE',
        [id],
      );
      if (
        row.revision !== revision ||
        row.archivedAt ||
        (publish && row.publishedAt)
      )
        throw conflict();
      if (publish) {
        await this.preview(row);
        const [active] = await m.query<{ id: string; version: number }[]>(
          `SELECT id,version FROM personal_document_versions
          WHERE family=$1 AND "publishedAt" IS NOT NULL AND "archivedAt" IS NULL`,
          [row.family],
        );
        if (active) {
          if (active.version >= row.version) throw conflict();
          await m.query(
            'UPDATE personal_document_versions SET "archivedAt"=now() WHERE id=$1',
            [active.id],
          );
          await this.audit(m, actor, 'archived', active.id);
        }
        await m.query(
          'UPDATE personal_document_versions SET "publishedAt"=now(),revision=revision+1 WHERE id=$1',
          [id],
        );
      } else {
        await m.query(
          'UPDATE personal_document_versions SET "archivedAt"=now() WHERE id=$1',
          [id],
        );
      }
      await this.audit(m, actor, publish ? 'published' : 'archived', id);
      return { id };
    });
  }

  private async organization(
    m: EntityManager,
    user: string,
    organization?: string,
  ) {
    if (!organization) return;
    const [row] = await m.query<Company[]>(
      `SELECT o."displayName",o."legalName" FROM partner_members m JOIN partner_organizations o
      ON o.id=m."organizationId" WHERE m."userId"=$1 AND o.id=$2 AND m.status='ACTIVE'
      AND o.status='ACTIVE' FOR SHARE OF m,o`,
      [user, organization],
    );
    if (!row) throw missing();
    return row;
  }

  async issue(
    actor: string,
    template: string,
    input: IssueInput,
    expected?: string,
  ) {
    return this.db.transaction(async (m) => {
      const [version] = await m.query<VersionRow[]>(
        `SELECT * FROM personal_document_versions
        WHERE id=$1 AND "publishedAt" IS NOT NULL AND "archivedAt" IS NULL FOR SHARE`,
        [template],
      );
      if (!version) throw conflict();
      const [recipient] = await m.query<{ nom: string }[]>(
        `SELECT concat_ws(' ',"firstName","lastName") AS nom FROM users
        WHERE id=$1 AND "isActive" AND "deletedAt" IS NULL FOR SHARE`,
        [input.recipientId],
      );
      if (!recipient) throw missing();
      const company = await this.organization(
        m,
        input.recipientId,
        input.organizationId,
      );
      const [car] = input.vehicleId
        ? await m.query<{ licensePlate: string }[]>(
            `SELECT "licensePlate" FROM vehicles WHERE id=$1
        AND "ownerId"=$2 AND "isActive" FOR SHARE`,
            [input.vehicleId, input.recipientId],
          )
        : [];
      if (input.vehicleId && !car) throw missing();
      const organisation = company?.displayName;
      const rendered = renderDocument(version, {
        raisonSociale: company?.legalName ?? undefined,
        nom: recipient.nom,
        organisation,
        immatriculation: car?.licensePlate,
        dateDebut: input.dateDebut?.split('-').reverse().join('/'),
        montantFC:
          input.montantFC === undefined
            ? undefined
            : input.montantFC
                .toLocaleString('fr-FR')
                .replace(/[\u202f\u00a0]/g, ' ') + ' FC',
      });
      const proof = digest(
        JSON.stringify([
          template,
          input.id,
          input.recipientId,
          input.organizationId,
          input.vehicleId,
          recipient.nom,
          organisation,
          car?.licensePlate,
          rendered,
        ]),
      );
      if (expected === undefined)
        return { proof, name: recipient.nom, organisation, ...rendered };
      if (!expected || proof !== expected) throw conflict();
      const pdf = await personalDocumentPdf(
        rendered,
        version.version,
        input.id,
      );
      const rows = await m.query<{ id: string }[]>(
        `INSERT INTO personal_documents(id,"templateId","recipientId","organizationId",
        "vehicleId",issuer,content,variables,pdf,digest) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT (id) DO NOTHING RETURNING id`,
        [
          input.id,
          template,
          input.recipientId,
          input.organizationId ?? null,
          input.vehicleId ?? null,
          actor,
          rendered.content,
          JSON.stringify(rendered.variables),
          pdf,
          digest(pdf),
        ],
      );
      if (!rows.length) throw conflict();
      await this.audit(m, actor, 'issued', template, input.id);
      return { id: input.id };
    });
  }

  async mine(actor: string, page: number, org?: string) {
    return this.db.transaction(async (m) => {
      await this.organization(m, actor, org);
      return m.query<SummaryRow[]>(
        `SELECT ${meta} FROM ${joined} WHERE ${owner}
        ORDER BY d."issuedAt" DESC,d.id LIMIT 25 OFFSET $3`,
        [actor, org ?? null, page * 25],
      );
    });
  }

  async open(actor: string, id: string, org?: string, accept?: AcceptInput) {
    return this.db.transaction(async (m) => {
      await this.organization(m, actor, org);
      const [row] = await m.query<
        (SummaryRow & { templateId: string; content: string; digest: string })[]
      >(
        `SELECT ${meta},d."templateId",d.content,d.digest FROM ${joined}
        WHERE ${owner} AND d.id=$3 FOR UPDATE OF d`,
        [actor, org ?? null, id],
      );
      if (!row) throw missing();
      if (accept) {
        if (
          !row.acceptance ||
          !row.openedAt ||
          accept.approved !== true ||
          row.digest !== accept.digest
        )
          throw conflict();
        if (!row.acceptedAt) {
          await m.query(
            'UPDATE personal_documents SET "acceptedAt"=now() WHERE id=$1',
            [id],
          );
          await this.audit(m, actor, 'accepted', row.templateId, id);
        }
        return { id };
      }
      if (!row.openedAt) {
        await m.query(
          'UPDATE personal_documents SET "openedAt"=now() WHERE id=$1',
          [id],
        );
        await this.audit(m, actor, 'opened', row.templateId, id);
      }
      return row;
    });
  }

  async download(actor: string, id: string, org?: string, admin = false) {
    return this.db.transaction(async (m) => {
      await this.organization(m, actor, org);
      const [row] = await m.query<{ pdf: Buffer; templateId: string }[]>(
        `SELECT d.pdf,d."templateId" FROM personal_documents d
        WHERE ${admin ? 'd.id=$1' : owner + ' AND d.id=$3'}`,
        admin ? [id] : [actor, org ?? null, id],
      );
      if (!row) throw missing();
      await this.audit(m, actor, 'download', row.templateId, id);
      return { base64: row.pdf.toString('base64') };
    });
  }
}
