import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, IsUUID, ValidateBy, ValidateIf } from 'class-validator';
import { isConditionInput, type ConditionInput } from '../conditions.js';

/** A template run without saving (`POST …/analyses/templates/preview`). */
export class PreviewTemplateDto {
  @IsUUID('all', { message: 'resourceId must be a UUID.' })
  resourceId!: string;

  @IsString({ message: 'templateId must be a string.' })
  templateId!: string;

  /** Distribution: the variable whose categories are shown. */
  @IsOptional()
  @IsString({ message: 'variable must be a string.' })
  variable?: string;

  /** Proportion: the conditions, 1 to 6. A yes/no variable, or one with its values or ranges. */
  @IsOptional()
  @IsArray({ message: 'conditions must be a list.' })
  @ArrayMaxSize(6, { message: 'conditions can have at most 6 items.' })
  @ValidateBy(
    { name: 'isCondition', validator: { validate: isConditionInput } },
    {
      each: true,
      message:
        'conditions can only contain variable names or { variable, valores } or { variable, rangos } objects; rangos are [from, to] pairs of whole numbers, in order, where null is no limit.',
    },
  )
  conditions?: ConditionInput[];

  /** Weighted mean: the measure. */
  @IsOptional()
  @IsString({ message: 'measure must be a string.' })
  measure?: string;

  /** Optional variable that splits the result; `null` or absent: only the total. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString({ message: 'group must be a string or null.' })
  group?: string | null;

  /** Variables that split every figure further (the server takes up to `MAX_BREAKDOWNS`). */
  @IsOptional()
  @IsArray({ message: 'breakdowns must be a list.' })
  @ArrayMaxSize(10, { message: 'breakdowns can have at most 10 items.' })
  @IsString({ each: true, message: 'breakdowns can only contain strings.' })
  breakdowns?: string[];

  @IsOptional()
  @IsIn(['exclude', 'include'], { message: 'missing must be exclude or include.' })
  missing?: 'exclude' | 'include';

  /** `omit` leaves the figures of low precision empty; without it they are shown with a mark. */
  @IsOptional()
  @IsIn(['mark', 'omit'], { message: 'lowPrecision must be mark or omit.' })
  lowPrecision?: 'mark' | 'omit';

  /** The edition of the analysis (an id of `editions`), needed when the resource has several. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString({ message: 'edition must be a string or null.' })
  edition?: string | null;
}
