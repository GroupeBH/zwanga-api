import type { SpreadsheetFile } from '../admin/spreadsheet';
import { ReportRow, tableReport } from './marketing.report';
import type { tripStatistics } from './marketing.trips';

type Trips = Awaited<ReturnType<typeof tripStatistics>>;

const INTERVAL_LABEL = {
  hour: 'heure',
  day: 'jour',
  week: 'semaine',
  month: 'mois',
} as const;

function indicators(data: Trips['current']): Record<string, number | null> {
  return {
    'Trajets publiés': data.published,
    'Trajets démarrés': data.started,
    'Trajets terminés': data.completed,
    'Demandes de passagers': data.requests,
    Réservations: data.bookings,
    'Places réservées confirmées': data.bookedSeats,
    'Publiés puis terminés (%)': data.completionPercent,
    'Publiés puis annulés (%)': data.cancellationPercent,
  };
}

/** Rapport des trajets : comptages agrégés, sans aucune donnée personnelle. */
export function tripsReport(
  data: Trips,
  format: 'xls' | 'pdf',
): Promise<SpreadsheetFile> {
  const { window: w } = data;
  const previous = indicators(data.previous);
  const statuses = data.current.statuses;
  const rows: ReportRow[] = [
    ['Indicateur', 'Période', 'Précédente'],
    ...Object.entries(indicators(data.current)).map(([label, value]) => [
      label,
      value,
      previous[label],
    ]),
    ['Statut actuel des trajets publiés', 'Trajets'],
    ['À venir', statuses.upcoming],
    ['En cours', statuses.ongoing],
    ['Terminés', statuses.completed],
    ['Annulés', statuses.cancelled],
    ['Expirés', statuses.expired],
    [`Instantané du ${data.asOf.slice(0, 16).replace('T', ' ')} UTC`, 'Valeur'],
    ['Trajets en cours', data.live.ongoing],
    ['Départs dans les deux heures', data.live.departingSoon],
    ['Trajets à venir', data.live.upcoming],
    ['Places libres sur ces trajets', data.live.availableSeats],
    ['Demandes ouvertes', data.live.openRequests],
    [
      `Activité par ${INTERVAL_LABEL[data.interval]}`,
      'Publiés',
      'Démarrés',
      'Terminés',
      'Demandes',
      'Réserv.',
    ],
    ...data.series.map((s) => [
      s.from.replace('T', ' '),
      s.published,
      s.started,
      s.completed,
      s.requests,
      s.bookings,
    ]),
  ];
  return tableReport(
    {
      name: `zwanga-trajets-${w.from}-${w.to}`,
      sheet: 'Trajets',
      heading: 'Zwanga / Trajets',
      title: `Trajets / ${w.from} au ${w.to} / Kinshasa`,
      subtitle: `Période précédente du ${w.previousFrom} au ${w.previousTo}, arrêtée au même moment de la journée`,
      rows,
      columns: [36, 250, 310, 370, 430, 495],
      continuation: [
        'Période',
        'Publiés',
        'Démarrés',
        'Terminés',
        'Demandes',
        'Réserv.',
      ],
      footer: 'Comptages agrégés, sans donnée personnelle.',
    },
    format,
  );
}
