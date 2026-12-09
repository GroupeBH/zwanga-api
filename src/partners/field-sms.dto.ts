import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

export const FIELD_SMS_MAX_RECIPIENTS = 100;

/** SMS d'un agent à des filleuls choisis : les numéros ne quittent jamais le serveur. */
export class FieldSmsDto {
  /** Rejouer la même demande (réseau mobile instable) ne renvoie pas le SMS. */
  @IsUUID('4') requestId: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(FIELD_SMS_MAX_RECIPIENTS)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  referralIds: string[];
  @IsString() @MinLength(1) @MaxLength(320) message: string;
}
