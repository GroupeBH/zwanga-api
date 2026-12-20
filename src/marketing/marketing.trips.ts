import type { EntityManager } from 'typeorm';
import { TripsDto, period, tripInterval } from './marketing.dto';

/* Statistiques de trajets pour le responsable marketing : uniquement des
   comptages, jamais de conducteur, de plaque, de lieu précis ni de passager.
   Les tables historiques stockent l'UTC sans fuseau ; une journée commence à
   minuit à Kinshasa. Comme la vue d'ensemble, seuls les comptes conducteur ou
   passager non supprimés sont comptés, pour que les mêmes chiffres concordent
   d'un écran à l'autre. */

const people = `u.role IN ('driver','passenger') AND u."deletedAt" IS NULL`;

// $3 recule la borne haute de N jours : la période précédente s'arrête au même
// moment de la journée, sinon « aujourd'hui » serait comparé à une journée entière.
const bounds = `SELECT ($1::date::timestamp AT TIME ZONE 'Africa/Kinshasa') AT TIME ZONE 'UTC' lo,
  least(now() AT TIME ZONE 'UTC' - $3::int * interval '1 day',
    (($2::date+1)::timestamp AT TIME ZONE 'Africa/Kinshasa') AT TIME ZONE 'UTC') hi`;

const totals = `WITH b AS (${bounds}), cohort AS MATERIALIZED (
  SELECT t.status::text status FROM trips t JOIN users u ON u.id=t."driverId",b
  WHERE ${people} AND t."createdAt">=b.lo AND t."createdAt"<b.hi
) SELECT count(*)::int published,
  count(*) FILTER(WHERE status='upcoming')::int upcoming,
  count(*) FILTER(WHERE status='ongoing')::int ongoing,
  count(*) FILTER(WHERE status='completed')::int "publishedCompleted",
  count(*) FILTER(WHERE status='cancelled')::int cancelled,
  count(*) FILTER(WHERE status='expired')::int expired,
  (SELECT count(*)::int FROM trips t JOIN users u ON u.id=t."driverId",b
    WHERE ${people} AND t."startedAt">=b.lo AND t."startedAt"<b.hi) started,
  (SELECT count(*)::int FROM trips t JOIN users u ON u.id=t."driverId",b
    WHERE ${people} AND t.status='completed' AND t."completedAt">=b.lo AND t."completedAt"<b.hi) completed,
  (SELECT count(*)::int FROM trip_requests q JOIN users u ON u.id=q."passengerId",b
    WHERE ${people} AND q."deletedAt" IS NULL AND q."createdAt">=b.lo AND q."createdAt"<b.hi) requests,
  (SELECT count(*)::int FROM bookings k JOIN users u ON u.id=k."passengerId",b
    WHERE ${people} AND k."createdAt">=b.lo AND k."createdAt"<b.hi) bookings,
  (SELECT coalesce(sum(k."numberOfSeats"),0)::int FROM bookings k JOIN users u ON u.id=k."passengerId",b
    WHERE ${people} AND k.status IN ('accepted','completed') AND k."createdAt">=b.lo AND k."createdAt"<b.hi) "bookedSeats"
FROM cohort`;

const live = `WITH n AS (SELECT now() AT TIME ZONE 'UTC' instant)
SELECT count(*) FILTER(WHERE t.status='ongoing')::int ongoing,
  count(*) FILTER(WHERE t.status='upcoming' AND t."departureDate">=n.instant
    AND t."departureDate"<n.instant+interval '2 hours')::int "departingSoon",
  count(*) FILTER(WHERE t.status='upcoming' AND t."departureDate">=n.instant)::int upcoming,
  coalesce(sum(t."availableSeats") FILTER(WHERE t.status='upcoming' AND t."departureDate">=n.instant),0)::int "availableSeats",
  (SELECT count(*)::int FROM trip_requests q JOIN users u ON u.id=q."passengerId"
    WHERE ${people} AND q."deletedAt" IS NULL AND q.status IN ('pending','offers_received')
    AND q."departureDateMax">=n.instant) "openRequests"
FROM n LEFT JOIN trips t ON t.status IN ('ongoing','upcoming')
  AND EXISTS(SELECT 1 FROM users u WHERE u.id=t."driverId" AND ${people})
GROUP BY n.instant`;

const local = (column: string) =>
  `date_trunc($4::text,(${column} AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Kinshasa')`;

// Les tranches s'arrêtent à l'heure, au jour ou à la semaine en cours : pas de
// zéros à venir qui feraient croire à une chute d'activité.
const series = `WITH b AS (${bounds}), buckets AS (
  SELECT generate_series(date_trunc($4::text,$1::date::timestamp),
    least(date_trunc($4::text,($2::date+1)::timestamp - interval '1 microsecond'),
      date_trunc($4::text,now() AT TIME ZONE 'Africa/Kinshasa')),
    ('1 '||$4::text)::interval) bucket
), events AS (
  SELECT ${local('t."createdAt"')} bucket,'published' kind FROM trips t JOIN users u ON u.id=t."driverId",b
    WHERE ${people} AND t."createdAt">=b.lo AND t."createdAt"<b.hi
  UNION ALL SELECT ${local('t."startedAt"')},'started' FROM trips t JOIN users u ON u.id=t."driverId",b
    WHERE ${people} AND t."startedAt">=b.lo AND t."startedAt"<b.hi
  UNION ALL SELECT ${local('t."completedAt"')},'completed' FROM trips t JOIN users u ON u.id=t."driverId",b
    WHERE ${people} AND t.status='completed' AND t."completedAt">=b.lo AND t."completedAt"<b.hi
  UNION ALL SELECT ${local('q."createdAt"')},'requests' FROM trip_requests q JOIN users u ON u.id=q."passengerId",b
    WHERE ${people} AND q."deletedAt" IS NULL AND q."createdAt">=b.lo AND q."createdAt"<b.hi
  UNION ALL SELECT ${local('k."createdAt"')},'bookings' FROM bookings k JOIN users u ON u.id=k."passengerId",b
    WHERE ${people} AND k."createdAt">=b.lo AND k."createdAt"<b.hi
), grouped AS (
  SELECT bucket,count(*) FILTER(WHERE kind='published')::int published,
    count(*) FILTER(WHERE kind='started')::int started,
    count(*) FILTER(WHERE kind='completed')::int completed,
    count(*) FILTER(WHERE kind='requests')::int requests,
    count(*) FILTER(WHERE kind='bookings')::int bookings
  FROM events GROUP BY bucket
) SELECT CASE WHEN $4::text='hour' THEN to_char(bucket,'YYYY-MM-DD"T"HH24:00')
    ELSE greatest(bucket::date,$1::date)::text END "from",
  coalesce(published,0) published,coalesce(started,0) started,coalesce(completed,0) completed,
  coalesce(requests,0) requests,coalesce(bookings,0) bookings
FROM buckets LEFT JOIN grouped USING(bucket) ORDER BY bucket`;

type TotalsRow = Record<
  | 'published'
  | 'upcoming'
  | 'ongoing'
  | 'publishedCompleted'
  | 'cancelled'
  | 'expired'
  | 'started'
  | 'completed'
  | 'requests'
  | 'bookings'
  | 'bookedSeats',
  number
>;

export interface TripBucket {
  from: string;
  published: number;
  started: number;
  completed: number;
  requests: number;
  bookings: number;
}

const rate = (n: number, d: number) =>
  d ? Math.round((n * 10000) / d) / 100 : null;

function shape(row: TotalsRow) {
  return {
    published: row.published,
    started: row.started,
    completed: row.completed,
    requests: row.requests,
    bookings: row.bookings,
    bookedSeats: row.bookedSeats,
    statuses: {
      upcoming: row.upcoming,
      ongoing: row.ongoing,
      completed: row.publishedCompleted,
      cancelled: row.cancelled,
      expired: row.expired,
    },
    completionPercent: rate(row.publishedCompleted, row.published),
    cancellationPercent: rate(row.cancelled, row.published),
  };
}

export const TRIP_DEFINITIONS = {
  live: 'Instantané : trajets en cours, départs prévus dans les deux prochaines heures, trajets à venir, places encore libres sur ces trajets et demandes de passagers encore ouvertes.',
  published:
    'Trajets créés dans la période. Leur répartition donne leur statut actuel.',
  activity:
    'Trajets démarrés ou terminés, demandes et réservations enregistrés dans la période, quelle que soit la date de publication du trajet.',
  bookedSeats:
    'Places des réservations créées dans la période et acceptées ou terminées.',
  previous:
    'Période de même durée juste avant, arrêtée au même moment de la journée.',
  privacy:
    'Comptages agrégés uniquement : aucun nom, téléphone, plaque ni adresse.',
};

type LiveRow = Record<
  'ongoing' | 'departingSoon' | 'upcoming' | 'availableSeats' | 'openRequests',
  number
>;

export async function tripStatistics(m: EntityManager, q: TripsDto) {
  const window = period(q);
  const interval = tripInterval(window.days, q.interval);
  const [current] = await m.query<TotalsRow[]>(totals, [
    window.from,
    window.to,
    0,
  ]);
  const [previous] = await m.query<TotalsRow[]>(totals, [
    window.previousFrom,
    window.previousTo,
    window.days,
  ]);
  const [now] = await m.query<LiveRow[]>(live);
  const buckets = await m.query<TripBucket[]>(series, [
    window.from,
    window.to,
    0,
    interval,
  ]);
  return {
    asOf: new Date().toISOString(),
    window,
    interval,
    live: now,
    current: shape(current),
    previous: shape(previous),
    series: buckets,
    definitions: TRIP_DEFINITIONS,
  };
}
