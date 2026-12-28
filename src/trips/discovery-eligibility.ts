// Keep the owner check correlated. PostGIS can
// underestimate a dense radius as one row: a decorrelated EXISTS then chooses
// a nested-loop sequential scan of users for every matching trip. A scalar
// boolean lookup remains a unique-key probe even with that row estimate.
// These expressions are internal SQL, never identifiers from a request.
export const discoveryAccountAvailableSql = `(SELECT account_owner."isActive" = true
  AND account_owner.status NOT IN ('inactive', 'suspended') FROM users account_owner
  WHERE account_owner.id = trip."driverId"::uuid) IS TRUE`;

// A scalar subquery can scan a small fleet once per trip. EXISTS inside
// the nullable branch lets PostgreSQL hash a small fleet once or probe the
// UUID primary key for a large fleet. Missing and disabled vehicles stay hidden.
export const discoveryVehicleAvailableSql = `("trip"."vehicleId" IS NULL OR
  EXISTS (SELECT 1 FROM vehicles v WHERE v.id=trip."vehicleId"::uuid AND v."isActive"=true))`;
