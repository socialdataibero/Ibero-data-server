import { Type } from 'class-transformer';
import { IsDefined, IsOptional, IsString, Matches, MinLength, ValidateNested } from 'class-validator';
import { PersonDto } from './person.dto.js';

export class CreateOrganizationDto {
  @IsString()
  @MinLength(2)
  name!: string;

  @IsString()
  @Matches(/^[a-z0-9-]+$/, { message: 'slug can only contain lowercase letters, numbers and hyphens' })
  slug!: string;

  @IsOptional()
  @IsString()
  description?: string;

  /** Its first ADMIN. Every organization has one from the start. */
  @IsDefined()
  @ValidateNested()
  @Type(() => PersonDto)
  firstAdmin!: PersonDto;
}
