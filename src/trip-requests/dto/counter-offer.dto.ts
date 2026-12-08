import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { PickType } from '@nestjs/swagger';
import { AcceptTripRequestDto } from './trip-request.dto';

export class CounterOfferDto extends PickType(AcceptTripRequestDto, [
  'requiresPassengerKyc', 'departureDate', 'departureReference',
  'departureCoordinates', 'arrivalReference', 'arrivalCoordinates',
] as const) {
  /** Only a driver client able to answer a passenger price opts into bargaining. */
  @IsOptional()
  @IsIn([1])
  negotiationVersion?: 1;

  @IsInt()
  @Min(1)
  @Max(1000000)
  pricePerSeat: number;

  @IsUUID()
  vehicleId: string;
}
