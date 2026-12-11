import { Transform } from 'class-transformer';
import { IsArray, IsOptional, IsString, MaxLength } from 'class-validator';

/** A harmonized view to save as a resource: one edition, or a survey with its `variables`. */
export class AttachHarmonizedDto {
  @IsOptional()
  @IsString({ message: 'editionId must be a string.' })
  editionId?: string;

  @IsOptional()
  @IsString({ message: 'surveyId must be a string.' })
  surveyId?: string;

  /** Canonical variables of the survey view, as `variables` in its download. */
  @IsOptional()
  @IsArray({ message: 'variables must be a list.' })
  @IsString({ each: true, message: 'variables can only contain strings.' })
  variables?: string[];

  /** Canonical variables to leave out, as `hidden` in its download. */
  @IsOptional()
  @IsArray({ message: 'hidden must be a list.' })
  @IsString({ each: true, message: 'hidden can only contain strings.' })
  hidden?: string[];

  /** Name of the resource, to tell it from others of the same survey. Blank is the same as none. */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'title must be a string.' })
  @MaxLength(200, { message: 'title must be at most 200 characters long.' })
  title?: string;
}
