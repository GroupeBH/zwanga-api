import type { EntityManager } from 'typeorm';
import { ProServiceCase } from './pro-service.entities';

// The quoted supplement must respect the same outstanding obligations as a new case.
export function outstandingCases(
  manager: EntityManager,
  ownerId: string,
  id?: string,
) {
  return manager
    .getRepository(ProServiceCase)
    .createQueryBuilder('c')
    .where(
      'c."ownerId" = :ownerId AND c."acceptedAt" IS NOT NULL AND (:id::uuid IS NULL OR c.id <> :id)',
      { ownerId, id: id ?? null },
    )
    .andWhere(
      `(c.status <> 'completed' OR EXISTS (SELECT 1 FROM pro_service_ledger l WHERE l."caseId" = c.id GROUP BY l."caseId" HAVING SUM(CASE WHEN l.kind = 'funding' THEN l."amountMinor" WHEN l.kind = 'repayment' THEN -l."amountMinor" ELSE 0 END) > 0))`,
    );
}

export function hasOutstandingCase(manager: EntityManager, ownerId: string, id?: string) {
  return outstandingCases(manager, ownerId, id).getExists();
}
