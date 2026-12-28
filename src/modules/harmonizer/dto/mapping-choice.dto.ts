import { IsArray, IsIn, IsOptional, IsString } from 'class-validator';
import { VALUE_TYPES, type ValueType } from '../harmonized-view.js';
import { SOURCE_ROLES, type SourceRole } from '../source-metadata.js';

export const NEW_CANONICAL = '__new__';
export const CANONICAL_PREFIX = 'cv:';

export class MappingChoiceDto {
  @IsString({ message: 'column must be a string.' })
  column!: string;
  @IsString({ message: 'choice must be a string.' })
  choice!: string;
  @IsOptional()
  @IsString({ message: 'newName must be a string.' })
  newName?: string;

  /** Descripción de la canónica que crea `__new__`. Sin ella se usa la del diccionario, si hay. */
  @IsOptional()
  @IsString({ message: 'newDescription must be a string.' })
  newDescription?: string;

  /** Tipo de la variable canónica. Si viene, se valida contra los valores y queda confirmado. */
  @IsOptional()
  @IsIn(VALUE_TYPES, {
    message: 'dataType must be "text", "integer" or "decimal".',
  })
  dataType?: ValueType;

  @IsOptional()
  @IsArray({ message: 'missingCodes must be a list.' })
  @IsString({ each: true, message: 'missingCodes can only contain strings.' })
  missingCodes?: string[];

  /** Sample design role of the column; absent or null = none. */
  @IsOptional()
  @IsIn(SOURCE_ROLES, { message: `role must be one of: ${SOURCE_ROLES.join(', ')}.` })
  role?: SourceRole | null;

  /**
   * With `role: "certainty"` only (and then required): the codes of the column, as in the file,
   * that mark a completely enumerated stratum. Ignored with any other role.
   */
  @IsOptional()
  @IsArray({ message: 'certaintyCodes must be a list.' })
  @IsString({ each: true, message: 'certaintyCodes can only contain strings.' })
  certaintyCodes?: string[];

  /**
   * With `role: "certainty"` only, and optional: the codes of the column, as in the file, of the
   * places the source declares without enough sample. Ignored with any other role.
   */
  @IsOptional()
  @IsArray({ message: 'insufficientCodes must be a list.' })
  @IsString({ each: true, message: 'insufficientCodes can only contain strings.' })
  insufficientCodes?: string[];
}
