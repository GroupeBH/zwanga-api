import type { EntityManager } from 'typeorm';
import { day, StorePlatform, StoreRange } from './store.types';

/**
 * Indicateurs de croissance par store, sans addition entre Google et Apple.
 * Chaque indicateur lit des jeux de données précis : une même mesure ventilée
 * par pays, version ou appareil décrit les mêmes installations, et les
 * ventilations ne s'additionnent jamais. Quand plusieurs jeux portent la même
 * mesure, le plus complet du jour est retenu.
 */
export const GROWTH_METRICS = [
  {
    platform: 'google',
    metric: 'google.installed_base',
    label: 'Installations actives',
    kind: 'level',
    datasets: ['installs'],
    description:
      'Appareils sur lesquels l’application est installée, au dernier jour publié par Google.',
  },
  {
    platform: 'google',
    metric: 'google.device_installs',
    label: 'Nouvelles installations',
    kind: 'flow',
    datasets: ['installs'],
    description: 'Installations sur appareils, réinstallations comprises.',
  },
  {
    platform: 'google',
    metric: 'google.device_uninstalls',
    label: 'Désinstallations',
    kind: 'flow',
    datasets: ['installs'],
    description: 'Désinstallations sur appareils.',
  },
  {
    platform: 'google',
    metric: 'google.store_visitors',
    label: 'Visiteurs de la fiche',
    kind: 'flow',
    datasets: ['store_performance'],
    description: 'Personnes ayant consulté la fiche Google Play.',
  },
  {
    platform: 'google',
    metric: 'google.store_acquisitions',
    label: 'Installations depuis la fiche',
    kind: 'flow',
    datasets: ['store_performance'],
    description:
      'Visiteurs de la fiche ayant installé l’application, selon Google.',
  },
  {
    platform: 'apple',
    metric: 'apple.impressions',
    label: 'Impressions',
    kind: 'flow',
    datasets: ['App Store Discovery and Engagement'],
    description:
      'Affichages de l’application dans l’App Store (recherche, pages, fiche) ; non uniques.',
  },
  {
    platform: 'apple',
    metric: 'apple.product_page_views',
    label: 'Vues de la page produit',
    kind: 'flow',
    datasets: ['App Store Discovery and Engagement'],
    description: 'Consultations de la page produit ; non uniques.',
  },
  {
    platform: 'apple',
    metric: 'apple.first_time_downloads',
    label: 'Premiers téléchargements',
    kind: 'flow',
    datasets: ['App Store Downloads'],
    description: 'Premier téléchargement par compte Apple.',
  },
  {
    platform: 'apple',
    metric: 'apple.redownloads',
    label: 'Retéléchargements',
    kind: 'flow',
    datasets: ['App Store Downloads'],
    description:
      'Comptes Apple ayant déjà téléchargé l’application auparavant.',
  },
  {
    platform: 'apple',
    metric: 'apple.deletions',
    label: 'Suppressions',
    kind: 'flow',
    datasets: [
      'App Store Installations and Deletions',
      'App Installations and Deletions',
    ],
    description:
      'Suppressions sur les appareils des utilisateurs ayant accepté le partage de données.',
  },
] as const;

export const GROWTH_RATES = [
  {
    platform: 'google',
    id: 'google.listing_conversion',
    label: 'Conversion de la fiche',
    numerator: 'google.store_acquisitions',
    denominator: 'google.store_visitors',
    description:
      'Installations depuis la fiche divisées par ses visiteurs, sur les jours où les deux sont publiés.',
  },
  {
    platform: 'apple',
    id: 'apple.impression_conversion',
    label: 'Impressions converties',
    numerator: 'apple.first_time_downloads',
    denominator: 'apple.impressions',
    description:
      'Premiers téléchargements divisés par les impressions. App Store Connect divise par des impressions uniques : son taux est plus élevé.',
  },
] as const;

type GrowthMetric = (typeof GROWTH_METRICS)[number];
type Point = {
  platform: StorePlatform;
  metric: string;
  date: string;
  value: string;
};
type ReviewRow = {
  platform: StorePlatform;
  count: number;
  unanswered: number;
  average: string | null;
  previousCount: number;
  previousAverage: string | null;
  overallCount: number;
  overallAverage: string | null;
  r1: number;
  r2: number;
  r3: number;
  r4: number;
  r5: number;
};

const shift = (date: string, days: number) =>
  day(new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000));

/** Période précédente de même longueur, juste avant la période demandée. */
export function previousStoreRange(range: StoreRange) {
  const days =
    Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86400000) + 1;
  return { from: shift(range.from, -days), to: shift(range.from, -1), days };
}

const round = (value: number) => Math.round(value * 10) / 10;
const toNumber = (value: string | null | undefined) =>
  value === null || value === undefined ? null : Number(value);

/** Somme sur la période, ou dernière valeur publiée pour un stock. */
function periodValue(
  kind: GrowthMetric['kind'],
  points: { date: string; value: number }[],
) {
  if (!points.length) return null;
  return kind === 'level'
    ? points.at(-1)!.value
    : points.reduce((sum, p) => sum + p.value, 0);
}

function rate(
  numerator: Map<string, number>,
  denominator: Map<string, number>,
  from: string,
  to: string,
) {
  let top = 0;
  let bottom = 0;
  for (const [date, value] of denominator) {
    const share = numerator.get(date);
    if (date < from || date > to || share === undefined) continue;
    top += share;
    bottom += value;
  }
  return bottom > 0 ? round((top / bottom) * 100) : null;
}

export async function storeGrowth(
  m: EntityManager,
  range: StoreRange,
  appIds: Record<StorePlatform, string>,
) {
  const previous = previousStoreRange(range);
  const wanted = GROWTH_METRICS.flatMap((g) =>
    (g.datasets as readonly string[]).map((dataset): string[] => [
      g.platform,
      appIds[g.platform],
      g.metric,
      dataset,
    ]),
  );
  const column = (index: number): string[] => wanted.map((row) => row[index]);
  // Une ligne par jour et par indicateur : somme des ventilations d'un même
  // jeu, puis le jeu le plus complet quand deux rapports portent la mesure.
  const daily = (where: string) => `
    WITH wanted(platform, app, metric, dataset) AS (
      SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[])
    ), per_dataset AS (
      SELECT m.platform, m.metric, m.date, SUM(m.value) AS value
      FROM store_metrics m
      JOIN wanted w ON w.platform = m.platform AND w.app = m."appId"
        AND w.metric = m.metric AND w.dataset = m.dataset
      WHERE ${where}
      GROUP BY m.platform, m.metric, m.date, m.dataset
    )
    SELECT platform, metric, date::text AS date, MAX(value)::text AS value
    FROM per_dataset GROUP BY platform, metric, date`;
  const params = [column(0), column(1), column(2), column(3)];
  const points = await m.query<Point[]>(
    `${daily('m.date BETWEEN $5::date AND $6::date')} ORDER BY date`,
    [...params, previous.from, range.to],
  );
  const latest = await m.query<Point[]>(
    `SELECT DISTINCT ON (platform, metric) platform, metric, date, value
     FROM (${daily('m.date <= $5::date')}) d
     ORDER BY platform, metric, date DESC`,
    [...params, day()],
  );
  const reviews = await m.query<ReviewRow[]>(
    `WITH r AS (
       SELECT platform, substring(content->>'modifiedAt', 1, 10) AS date,
         NULLIF(content->>'response', '') IS NULL AS unanswered,
         CASE WHEN content->>'rating' ~ '^[1-5]$' THEN (content->>'rating')::int END AS rating
       FROM store_records
       WHERE kind = 'review' AND ((platform = 'google' AND "appId" = $1)
         OR (platform = 'apple' AND "appId" = $2))
     )
     SELECT platform,
       count(*) FILTER (WHERE date BETWEEN $3 AND $4)::int AS count,
       count(*) FILTER (WHERE date BETWEEN $3 AND $4 AND unanswered)::int AS unanswered,
       round(avg(rating) FILTER (WHERE date BETWEEN $3 AND $4), 2)::text AS average,
       count(*) FILTER (WHERE date BETWEEN $5 AND $6)::int AS "previousCount",
       round(avg(rating) FILTER (WHERE date BETWEEN $5 AND $6), 2)::text AS "previousAverage",
       count(*)::int AS "overallCount",
       round(avg(rating), 2)::text AS "overallAverage",
       count(*) FILTER (WHERE date BETWEEN $3 AND $4 AND rating = 1)::int AS r1,
       count(*) FILTER (WHERE date BETWEEN $3 AND $4 AND rating = 2)::int AS r2,
       count(*) FILTER (WHERE date BETWEEN $3 AND $4 AND rating = 3)::int AS r3,
       count(*) FILTER (WHERE date BETWEEN $3 AND $4 AND rating = 4)::int AS r4,
       count(*) FILTER (WHERE date BETWEEN $3 AND $4 AND rating = 5)::int AS r5
     FROM r GROUP BY platform`,
    [
      appIds.google,
      appIds.apple,
      range.from,
      range.to,
      previous.from,
      previous.to,
    ],
  );
  // Pays qui téléchargent le plus : indicateur principal de chaque store, ventilé par pays.
  const countries = await m.query<
    { platform: StorePlatform; country: string | null; value: string }[]
  >(
    `SELECT platform, country, value FROM (
       SELECT m.platform, m.dimension::jsonb->>'country' AS country, SUM(m.value)::text AS value,
         row_number() OVER (PARTITION BY m.platform ORDER BY SUM(m.value) DESC, m.dimension::jsonb->>'country') AS rank
       FROM store_metrics m
       WHERE ((m.platform = 'google' AND m."appId" = $1 AND m.metric = 'google.device_installs' AND m.dataset = 'installs')
           OR (m.platform = 'apple' AND m."appId" = $2 AND m.metric = 'apple.first_time_downloads' AND m.dataset = 'App Store Downloads'))
         AND m.date BETWEEN $3::date AND $4::date AND m.dimension LIKE '{%'
       GROUP BY m.platform, m.dimension::jsonb->>'country'
     ) ranked WHERE rank <= 5 ORDER BY platform, rank`,
    [appIds.google, appIds.apple, range.from, range.to],
  );
  const imports = await m.query<
    { platform: StorePlatform; task: string; completedAt: Date | null }[]
  >(
    `SELECT platform, task, max("completedAt") AS "completedAt"
     FROM store_sync_jobs
     WHERE state = 'succeeded' AND task IN ('reports', 'reviews')
       AND ((platform = 'google' AND "appId" = $1) OR (platform = 'apple' AND "appId" = $2))
     GROUP BY platform, task`,
    [appIds.google, appIds.apple],
  );
  const [registrations] = await m.query<
    { current: number; previous: number }[]
  >(
    `SELECT
       count(*) FILTER (WHERE "createdAt" >= $3::date)::int AS current,
       count(*) FILTER (WHERE "createdAt" < $3::date)::int AS previous
     FROM users
     WHERE role IN ('passenger', 'driver')
       AND "createdAt" >= $1::date AND "createdAt" < $2::date + interval '1 day'`,
    [previous.from, range.to, range.from],
  );

  const days = Array.from({ length: previous.days }, (_, i) =>
    shift(range.from, i),
  );
  const series = (platform: StorePlatform, metric: string) =>
    new Map(
      points
        .filter((p) => p.platform === platform && p.metric === metric)
        .map((p) => [p.date, Number(p.value)]),
    );
  const platforms = (['google', 'apple'] as const).map((platform) => {
    const metrics = GROWTH_METRICS.filter((g) => g.platform === platform).map(
      (g) => {
        const values = series(platform, g.metric);
        const within = (from: string, to: string) =>
          [...values]
            .filter(([date]) => date >= from && date <= to)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([date, value]) => ({ date, value }));
        const current = within(range.from, range.to);
        const before = within(previous.from, previous.to);
        const last = latest.find(
          (p) => p.platform === platform && p.metric === g.metric,
        );
        return {
          metric: g.metric,
          label: g.label,
          kind: g.kind,
          description: g.description,
          current: periodValue(g.kind, current),
          previous: periodValue(g.kind, before),
          observedDays: current.length,
          previousObservedDays: before.length,
          expectedDays: previous.days,
          latest: last ? { date: last.date, value: Number(last.value) } : null,
          daily: days.map((date) => ({
            date,
            value: values.get(date) ?? null,
          })),
        };
      },
    );
    const rates = GROWTH_RATES.filter((r) => r.platform === platform).map(
      (r) => {
        const top = series(platform, r.numerator);
        const bottom = series(platform, r.denominator);
        return {
          id: r.id,
          label: r.label,
          description: r.description,
          current: rate(top, bottom, range.from, range.to),
          previous: rate(top, bottom, previous.from, previous.to),
        };
      },
    );
    const row = reviews.find((r) => r.platform === platform);
    const finished = (task: string) =>
      imports.find((i) => i.platform === platform && i.task === task)
        ?.completedAt ?? null;
    // Dernier jour publié par le store, quelle que soit la période choisie.
    const observed = latest
      .filter((p) => p.platform === platform)
      .map((p) => p.date);
    return {
      platform,
      configured: !!appIds[platform],
      dataThrough: observed.reduce<string | null>(
        (max, date) => (!max || date > max ? date : max),
        null,
      ),
      lastImport: {
        reports: finished('reports'),
        reviews: finished('reviews'),
      },
      metrics,
      rates,
      countries: countries
        .filter((c) => c.platform === platform)
        .map((c) => ({ country: c.country, value: Number(c.value) })),
      reviews: {
        count: row?.count ?? 0,
        unanswered: row?.unanswered ?? 0,
        average: toNumber(row?.average),
        previousCount: row?.previousCount ?? 0,
        previousAverage: toNumber(row?.previousAverage),
        ratings: {
          1: row?.r1 ?? 0,
          2: row?.r2 ?? 0,
          3: row?.r3 ?? 0,
          4: row?.r4 ?? 0,
          5: row?.r5 ?? 0,
        },
        overall: {
          count: row?.overallCount ?? 0,
          average: toNumber(row?.overallAverage),
        },
      },
    };
  });
  return {
    ...range,
    previousFrom: previous.from,
    previousTo: previous.to,
    days: previous.days,
    generatedAt: new Date().toISOString(),
    comparableAcrossStores: false as const,
    platforms,
    registrations: registrations ?? { current: 0, previous: 0 },
    notes: [
      'Google et Apple ne mesurent pas la même chose : leurs chiffres ne s’additionnent pas.',
      'Les stores publient avec un à trois jours de retard ; un jour sans rapport est une absence de donnée, pas un zéro.',
      'Les avis sont ceux importés et datés de leur dernière modification ; Google ne fournit que les avis récents.',
      'Les inscriptions Zwanga ne sont pas attribuées à un store.',
    ],
  };
}

export type StoreGrowth = Awaited<ReturnType<typeof storeGrowth>>;
