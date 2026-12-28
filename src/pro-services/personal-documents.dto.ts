import {
  IsBoolean,
  IsDateString,
  IsInt,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';

import { Transform } from 'class-transformer';

// The global validation pipe casts 'false' to true and empty strings to zero.
// Preserve the original JSON types before checking attestations and amounts.
const RawInput = () =>
  Transform(({ obj, key }) => (obj as Record<string, unknown>)[key], {
    toClassOnly: true,
  });

export class DraftInput {
  @RawInput()
  @IsString()
  @Length(1, 120)
  @Matches(/^[^\r\n{}]+$/)
  title: string;
  @RawInput()
  @IsString()
  @Length(1, 15000)
  source: string;
  @RawInput() @IsBoolean() acceptance: boolean;
}

export class NewVersion extends DraftInput {
  @ValidateIf((_, value) => value !== undefined) @IsUUID() from?: string;
}
export class Revision {
  @RawInput() @IsInt() @Min(1) revision: number;
}
export class EditVersion extends DraftInput {
  @RawInput() @IsInt() @Min(1) revision: number;
}
export class IssueInput {
  @IsUUID() id: string;
  @IsUUID() recipientId: string;
  @ValidateIf((_, value) => value !== undefined)
  @IsUUID()
  organizationId?: string;
  @ValidateIf((_, value) => value !== undefined) @IsUUID() vehicleId?: string;
  @ValidateIf((_, value) => value !== undefined)
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d\d-\d\d$/)
  dateDebut?: string;
  @ValidateIf((_, value) => value !== undefined)
  @RawInput()
  @IsInt()
  @Min(0)
  @Max(999999999999)
  montantFC?: number;
}
export class ConfirmIssue extends IssueInput {
  @RawInput() @IsString() @Matches(/^[a-f0-9]{64}$/) proof: string;
}
export class AcceptInput {
  @RawInput() @IsString() @Matches(/^[a-f0-9]{64}$/) digest: string;
  @RawInput() @IsBoolean() approved: boolean;
}
export class DocumentPage {
  @ValidateIf((_, value) => value !== undefined)
  @RawInput()
  @IsString()
  @Matches(/^\d{1,6}$/)
  page?: string;
}
