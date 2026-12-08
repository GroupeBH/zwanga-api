import { Transform } from 'class-transformer';
import { IsIn, IsString, Length } from 'class-validator';
const trim = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;
export class SaveDriverCardDto {
  @Transform(trim) @IsString() @Length(1, 80) firstName: string;
  @Transform(trim) @IsString() @Length(1, 80) lastName: string;
  @IsIn(['DRAFT', 'ACTIVE', 'REVOKED']) status: 'DRAFT' | 'ACTIVE' | 'REVOKED';
}
