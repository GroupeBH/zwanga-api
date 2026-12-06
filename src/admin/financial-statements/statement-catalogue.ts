import type { Nature, Segment, Source } from './statement.types';
export const SEGMENTS: Record<Segment, string> = {
  trips: 'Trajets',
  subscriptions: 'Abonnements',
  tokens: 'Jetons',
  referral: 'Parrainage',
  promotions: 'Promotions et bonus',
  asset_credit: 'Crédit matériel',
  pro: 'Zwanga Pro',
  other: 'Autres',
};
export interface LineDefinition {
  id: string;
  label: string;
  definition: string;
  segment: Segment;
  source: Source;
  tokens?: boolean;
  subset?: boolean;
}
const line = (
  id: string,
  label: string,
  definition: string,
  segment: Segment,
  source: Source,
  tokens = false,
  subset = false,
): LineDefinition => ({
  id,
  label,
  definition,
  segment,
  source,
  tokens,
  subset,
});
export const SECTIONS: Array<{
  id: string;
  label: string;
  totalId: string;
  totalLabel: string;
  nature: Nature;
  lines: LineDefinition[];
}> = [
  {
    id: 'income.revenue',
    label: 'Produits',
    totalId: 'income.revenue_total',
    totalLabel: 'Total des produits',
    nature: 'positive',
    lines: [
      line(
        'income.trip_commissions',
        'Commissions sur trajets payés en ligne ou en jetons',
        'Commissions enregistrées avec les gains non annulés des conducteurs, en CDF.',
        'trips',
        'trips',
      ),
      line(
        'income.cash_commissions',
        'Commissions sur trajets payés en espèces',
        'Commissions capturées rattachées à une réservation réelle, datées de son encaissement ou de sa dépose.',
        'trips',
        'trips',
      ),
      line(
        'income.cash_penalties',
        'Pénalités sur les trajets en espèces',
        'Pénalités constatées à la confirmation du trajet, payées ou encore dues.',
        'trips',
        'trips',
      ),
      line(
        'income.subscriptions_money',
        'Abonnements Pro payés en Mobile Money',
        'Paiements réussis d’abonnements en CDF, à leur date effective de paiement.',
        'subscriptions',
        'subscriptions',
      ),
      line(
        'income.subscriptions_tokens',
        'Abonnements Pro payés en jetons',
        'Jetons débités pour les abonnements, valorisés à la date de l’opération.',
        'subscriptions',
        'subscriptions',
        true,
      ),
      line(
        'income.financing_fees',
        'Frais de crédit remboursés',
        'Part proportionnelle des frais dans les remboursements, reversals compris, hors remises ; répartie entre crédit matériel et Zwanga Pro.',
        'asset_credit',
        'credits',
      ),
    ],
  },
  {
    id: 'income.expenses',
    label: 'Charges',
    totalId: 'income.expenses_total',
    totalLabel: 'Total des charges',
    nature: 'negative',
    lines: [
      line(
        'income.first_trip_subsidy',
        'Subventions du premier trajet',
        'Subventions effectivement enregistrées sur les gains non annulés ; les anciens montants ne sont pas recalculés au plafond actuel.',
        'promotions',
        'bookings',
      ),
      line(
        'income.welcome_bonus',
        'Bonus de bienvenue',
        'Jetons de bienvenue attribués, valorisés à la date de leur attribution.',
        'promotions',
        'tokens',
        true,
      ),
      line(
        'income.trip_loyalty',
        'Récompenses de fidélité',
        'Récompenses en jetons liées aux trajets et réservations, valorisées à leur date.',
        'promotions',
        'tokens',
        true,
      ),
      line(
        'income.subscription_rewards',
        'Bonus offerts aux abonnés',
        'Jetons offerts aux abonnés, valorisés à la date de leur attribution.',
        'promotions',
        'tokens',
        true,
      ),
      line(
        'income.referral_rewards',
        'Commissions de parrainage',
        'Récompenses en CDF créées, moins celles annulées sur la période, plus les anciens bonus d’attribution en jetons.',
        'referral',
        'referrals',
      ),
      line(
        'income.manual_token_credits',
        'Jetons ajoutés à la main (solde net)',
        'Ajustements manuels nets en jetons ; un net débiteur est signalé et non compté comme une charge.',
        'promotions',
        'tokens',
        true,
      ),
      line(
        'income.early_settlement_discounts',
        'Remises pour remboursement anticipé',
        'Remises enregistrées dans le journal de crédit, en centimes convertis en CDF.',
        'pro',
        'credits',
      ),
    ],
  },
  {
    id: 'cash.in',
    label: 'Encaissements',
    totalId: 'cash.in_total',
    totalLabel: 'Total encaissé',
    nature: 'positive',
    lines: [
      line(
        'cash.in.trips',
        'Paiements de trajets',
        'Paiements réussis en CDF ; un seul paiement retenu par réservation, les doublons étant signalés.',
        'trips',
        'payments',
      ),
      line(
        'cash.in.token_purchases',
        'Achats de jetons',
        'Recharges réellement payées, et non produits du compte de résultat.',
        'tokens',
        'payments',
      ),
      line(
        'cash.in.subscriptions',
        'Abonnements Pro',
        'Paiements réussis d’abonnements en CDF.',
        'subscriptions',
        'payments',
      ),
      line(
        'cash.in.other',
        'Autres paiements reçus',
        'Autres paiements réussis ; les finalités non reconnues sont signalées.',
        'other',
        'payments',
      ),
      line(
        'cash.in.services_declared',
        'Sommes reçues par Zwanga Services (déclarées)',
        'Acomptes et remboursements hors plateforme saisis par l’équipe, en CDF.',
        'pro',
        'pro',
      ),
    ],
  },
  {
    id: 'cash.out',
    label: 'Décaissements',
    totalId: 'cash.out_total',
    totalLabel: 'Total décaissé',
    nature: 'negative',
    lines: [
      line(
        'cash.out.driver_payouts',
        'Versements des gains aux conducteurs',
        'Versements confirmés réussis par le prestataire, à leur date de paiement.',
        'trips',
        'payments',
      ),
      line(
        'cash.out.referral_payouts',
        'Retraits de parrainage',
        'Retraits de parrainage confirmés réussis.',
        'referral',
        'payments',
      ),
      line(
        'cash.out.token_withdrawals',
        'Retraits de jetons (ancien service)',
        'Retraits historiques de jetons confirmés réussis.',
        'tokens',
        'payments',
      ),
      line(
        'cash.out.admin_payouts',
        'Virements libres de Zwanga',
        'Virements administratifs confirmés réussis.',
        'other',
        'payments',
      ),
      line(
        'cash.out.refunds',
        'Remboursements de paiements',
        'Remboursements PawaPay terminés en CDF, à leur date de réalisation.',
        'other',
        'payments',
      ),
      line(
        'cash.out.services_funding',
        'Avances versées par Zwanga Services (déclarées)',
        'Avances hors plateforme saisies par l’équipe, en CDF.',
        'pro',
        'pro',
      ),
    ],
  },
  {
    id: 'position.liabilities',
    label: 'Engagements',
    totalId: 'position.liabilities_total',
    totalLabel: 'Total des engagements connus',
    nature: 'negative',
    lines: [
      line(
        'position.tokens_purchased',
        'Jetons achetés non utilisés',
        'Somme des mouvements d’origine achetée jusqu’à la date de fin, valorisée au tarif de fin de période.',
        'tokens',
        'tokens',
        true,
      ),
      line(
        'position.tokens_other',
        'Jetons offerts ou anciens non utilisés',
        'Solde total des jetons moins ceux d’origine achetée ; les origines anciennes inconnues sont signalées.',
        'tokens',
        'tokens',
        true,
      ),
      line(
        'position.driver_earnings',
        'Gains des conducteurs à verser',
        'Gains nets moins retenues de crédit datées et versements réussis. Historique indisponible si une annulation ultérieure empêche la reconstitution.',
        'trips',
        'payments',
      ),
      line(
        'position.referral_balances',
        'Gains de parrainage à verser',
        'Mouvements des compartiments en attente, disponibles et réservés, valorisés au tarif de retrait de 10 CDF par jeton.',
        'referral',
        'referrals',
        true,
      ),
      line(
        'position.pro_deposits',
        'Acomptes et avances reçus (Zwanga Pro)',
        'Soldes créditeurs des comptes d’acomptes et de prépaiements du journal Pro.',
        'pro',
        'credits',
      ),
      line(
        'position.supplier_payable',
        'Dû aux fournisseurs (Zwanga Pro)',
        'Solde créditeur du compte fournisseur du journal Pro ; rapprocher avec les virements externes.',
        'pro',
        'credits',
      ),
    ],
  },
  {
    id: 'position.receivables',
    label: 'Créances',
    totalId: 'position.receivables_total',
    totalLabel: 'Total des créances connues',
    nature: 'positive',
    lines: [
      line(
        'position.credit_outstanding',
        'Crédits restant à rembourser',
        'Principal des crédits activés moins les remboursements et remises datés, plancher zéro par contrat.',
        'asset_credit',
        'credits',
      ),
      line(
        'position.credit_overdue',
        'dont échéances en retard',
        'Sous-ensemble des crédits, disponible seulement à la date courante ; exclu du total des créances.',
        'asset_credit',
        'credits',
        false,
        true,
      ),
      line(
        'position.cash_commission_debts',
        'Commissions espèces dues par les conducteurs',
        'Dette actuelle des commissions capturées de réservations, valorisée au tarif figé ; historique non reconstituable.',
        'trips',
        'trips',
      ),
      line(
        'position.cash_penalty_debts',
        'Pénalités espèces non réglées',
        'Pénalités constatées moins les débits de jetons datés, valorisés au tarif figé de chaque pénalité.',
        'trips',
        'trips',
      ),
      line(
        'position.services_advances',
        'Avances Zwanga Services à récupérer (déclarées)',
        'Avances moins remboursements déclarés avant la date de fin, plancher zéro par dossier.',
        'pro',
        'pro',
      ),
    ],
  },
];
export const METHOD = [
  'États de gestion indicatifs, non comptes annuels certifiés. Aucun solde bancaire ni coût fournisseur exhaustif.',
  'Dates civiles de Kinshasa (UTC+1), borne finale exclusive. Même instantané SQL pour les deux périodes.',
  'Flux selon la date effective du paiement réussi. Cash encaissé directement par un conducteur exclu des flux Zwanga.',
  'CDF uniquement dans les états ; devises étrangères présentées séparément, sans conversion.',
  'Jetons : valeur figée prioritaire ; sinon barème historique estimé à partir des premières observations (100, puis 25, puis 10 CDF). Dates de bascule à confirmer.',
  'Réévaluations de jetons, marges commerciales Pro non réalisées et frais non enregistrés exclus du résultat.',
  'Les annulations sans journal daté rendent certaines positions historiques indisponibles. Aucun filtre sur les comptes supprimés.',
];
