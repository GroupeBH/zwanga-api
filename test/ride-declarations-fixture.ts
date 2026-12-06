import type { DataSource } from 'typeorm';
import type { BookingsService } from '../src/bookings/bookings.service';
import type { ArrivalAssistanceService } from '../src/bookings/arrival-assistance.service';
import { RideDeclarationsService } from '../src/ride-declarations/ride-declarations.service';
import { DeclareRideStageService } from '../src/ride-declarations/commands/declare-ride-stage.service';
import { RideDeclarationReadsService } from '../src/ride-declarations/queries/ride-declaration-reads.service';
import { RideEffectsService } from '../src/ride-declarations/ride-effects.service';
import { TypeOrmRideDeclarationRepository } from '../src/ride-declarations/repositories/typeorm-ride-declaration.repository';
import { TypeOrmRideEffectsRepository } from '../src/ride-declarations/repositories/typeorm-ride-effects.repository';

/** Real use cases/adapters. Callers isolate DB and external effects, never the decisions. */
export function rideDeclarationsFixture(
  db: DataSource,
  bookings: BookingsService,
  assistance?: ArrivalAssistanceService,
): RideDeclarationsService {
  const repository = new TypeOrmRideDeclarationRepository(db);
  return new RideDeclarationsService(
    new DeclareRideStageService(repository, assistance),
    new RideDeclarationReadsService(repository),
    new RideEffectsService(new TypeOrmRideEffectsRepository(db), bookings),
    bookings,
  );
}
