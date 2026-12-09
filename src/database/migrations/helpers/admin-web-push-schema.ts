import type { QueryRunner } from 'typeorm';

// Frozen contract for migration 1780000163000. Future schema changes belong in
// new migrations. Check metadata only: no endpoint, auth key or delivery is read.
type Column = [type: string, nullable: boolean, defaultSql: string | null];
type RelationMetadata = {
  relkind: string;
  relpersistence: string;
  relrowsecurity: boolean;
  current_schema: boolean;
};
type ColumnMetadata = {
  name: string;
  type: string;
  nullable: boolean;
  defaultSql: string | null;
  attidentity: string;
  attgenerated: string;
};
type ConstraintMetadata = {
  definition: string;
  convalidated: boolean;
  condeferrable: boolean;
};
type IndexMetadata = {
  relkind: string;
  correct_table: boolean;
  indisvalid: boolean;
  indisready: boolean;
  indislive: boolean;
  indisunique: boolean;
  no_include: boolean;
  amname: string;
  predicate: string | null;
  keys: string[];
};
const id: Column = ['uuid', false, 'gen_random_uuid()'];
const time: Column = ['timestamp with time zone', false, 'now()'];
const tables: Record<
  string,
  { columns: Record<string, Column>; constraints: string[] }
> = {
  admin_web_push_subscriptions: {
    columns: {
      id,
      userId: ['uuid', false, null],
      endpoint: ['text', false, null],
      p256dh: ['text', false, null],
      auth: ['text', false, null],
      createdAt: time,
      updatedAt: time,
    },
    constraints: [
      'PRIMARY KEY (id)',
      'UNIQUE (endpoint)',
      'FOREIGN KEY ("userId") REFERENCES users(id) ON DELETE CASCADE',
    ],
  },
  admin_web_push_deliveries: {
    columns: {
      id,
      notificationId: ['uuid', false, null],
      subscriptionId: ['uuid', false, null],
      status: ['text', false, "'pending'::text"],
      attempts: ['integer', false, '0'],
      retryAt: time,
      leaseToken: ['uuid', true, null],
      createdAt: time,
      sentAt: ['timestamp with time zone', true, null],
    },
    constraints: [
      'PRIMARY KEY (id)',
      'UNIQUE ("notificationId", "subscriptionId")',
      'FOREIGN KEY ("notificationId") REFERENCES notifications(id) ON DELETE CASCADE',
      'FOREIGN KEY ("subscriptionId") REFERENCES admin_web_push_subscriptions(id) ON DELETE CASCADE',
      "CHECK ((status = ANY (ARRAY['pending'::text, 'sent'::text, 'failed'::text, 'suppressed'::text])))",
    ],
  },
};
const indexes = [
  {
    name: 'IDX_admin_web_push_user',
    table: 'admin_web_push_subscriptions',
    keys: ['"userId"'],
    predicate: null,
  },
  {
    name: 'IDX_admin_web_push_due',
    table: 'admin_web_push_deliveries',
    keys: ['"retryAt"', 'id'],
    predicate: "(status = 'pending'::text)",
  },
  {
    name: 'IDX_notifications_field_requests',
    table: 'notifications',
    keys: ['"createdAt"', '"userId"'],
    predicate: "((data ->> 'type'::text) = 'field_request_created'::text)",
  },
];

function mismatch(object: string, part: string): never {
  // Never include catalog values: a drifted column default could contain a secret.
  throw new Error(
    `ADMIN_WEB_PUSH_SCHEMA_MISMATCH: ${object} (${part}). Review the schema; no automatic data repair.`,
  );
}

export async function assertAdminWebPushSchema(
  q: QueryRunner,
  allowMissing: boolean,
): Promise<void> {
  for (const [name, expected] of Object.entries(tables)) {
    const [relation] = (await q.query(
      `SELECT c.relkind, c.relpersistence, c.relrowsecurity,
      n.nspname = current_schema() AS current_schema FROM pg_class c
      JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.oid=to_regclass($1)`,
      [name],
    )) as RelationMetadata[];
    if (!relation) {
      if (allowMissing) continue;
      mismatch(name, 'missing table');
    }
    if (
      relation.relkind !== 'r' ||
      relation.relpersistence !== 'p' ||
      relation.relrowsecurity ||
      !relation.current_schema
    )
      mismatch(name, 'relation');
    const columns = (await q.query(
      `SELECT a.attname AS name, format_type(a.atttypid,a.atttypmod) AS type,
      NOT a.attnotnull AS nullable, pg_get_expr(d.adbin,d.adrelid) AS "defaultSql",
      a.attidentity, a.attgenerated FROM pg_attribute a
      LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
      WHERE a.attrelid=to_regclass($1) AND a.attnum>0 AND NOT a.attisdropped`,
      [name],
    )) as ColumnMetadata[];
    if (columns.length !== Object.keys(expected.columns).length)
      mismatch(name, 'columns');
    for (const column of columns) {
      const spec = expected.columns[column.name];
      if (
        !spec ||
        column.type !== spec[0] ||
        column.nullable !== spec[1] ||
        column.defaultSql !== spec[2] ||
        column.attidentity ||
        column.attgenerated
      )
        mismatch(name, 'columns/defaults');
    }
    const constraints = (await q.query(
      `SELECT pg_get_constraintdef(oid) AS definition,
      convalidated, condeferrable FROM pg_constraint
      WHERE conrelid=to_regclass($1) AND contype IN ('p','u','f','c','x')`,
      [name],
    )) as ConstraintMetadata[];
    if (
      constraints.length !== expected.constraints.length ||
      constraints.some((c) => !c.convalidated || c.condeferrable) ||
      JSON.stringify(constraints.map((c) => c.definition).sort()) !==
        JSON.stringify([...expected.constraints].sort())
    )
      mismatch(name, 'constraints');
  }
  for (const index of indexes) {
    const [existing] = (await q.query(
      `SELECT c.relkind,
      i.indrelid=to_regclass($2) AS correct_table, i.indisvalid, i.indisready, i.indislive,
      i.indisunique, i.indnatts=i.indnkeyatts AS no_include, am.amname,
      pg_get_expr(i.indpred,i.indrelid) AS predicate,
      ARRAY(SELECT pg_get_indexdef(c.oid,k,false) FROM generate_series(1,i.indnatts::integer) k) AS keys
      FROM pg_class c LEFT JOIN pg_index i ON i.indexrelid=c.oid
      LEFT JOIN pg_am am ON am.oid=c.relam WHERE c.oid=to_regclass($1)`,
      [`"${index.name}"`, index.table],
    )) as IndexMetadata[];
    if (!existing) {
      if (allowMissing) continue;
      mismatch(index.name, 'missing index');
    }
    if (
      existing.relkind !== 'i' ||
      !existing.correct_table ||
      !existing.indisvalid ||
      !existing.indisready ||
      !existing.indislive ||
      existing.indisunique ||
      !existing.no_include ||
      existing.amname !== 'btree' ||
      existing.predicate !== index.predicate ||
      JSON.stringify(existing.keys) !== JSON.stringify(index.keys)
    )
      mismatch(index.name, 'index definition');
  }
}
