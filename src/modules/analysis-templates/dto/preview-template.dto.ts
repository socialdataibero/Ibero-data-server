import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, IsUUID, MaxLength, ValidateBy, ValidateIf } from 'class-validator';
import { isConditionInput, type ConditionInput } from '../conditions.js';
import { CRITERION_IDS, type CriterionId } from '../criteria.js';
import { GAP_MODES, isGapComparison, type GapComparison, type GapMode } from '../gap.js';
import { MULTIPLIERS, type Multiplier } from '../ratio.js';

const IsCondition = (field: string) =>
  ValidateBy(
    { name: 'isCondition', validator: { validate: isConditionInput } },
    {
      each: true,
      message: `${field} can only contain variable names or { variable, valores } or { variable, rangos } objects; rangos are [from, to] pairs of whole numbers, in order, where null is no limit.`,
    },
  );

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

  /**
   * Proportion: the conditions, 1 to 6. A yes/no variable, or one with its values or ranges.
   * Combinations: 2 to 4 yes/no variables. Gap: one, or `measure`.
   */
  @IsOptional()
  @IsArray({ message: 'conditions must be a list.' })
  @ArrayMaxSize(6, { message: 'conditions can have at most 6 items.' })
  @IsCondition('conditions')
  conditions?: ConditionInput[];

  /** Ratio, combinations and gap: one with a name (of the listing), instead of writing its conditions. */
  @IsOptional()
  @IsString({ message: 'preset must be a string.' })
  preset?: string | null;

  /** Ratio: the conditions of each part, 1 to 3, met all at once. */
  @IsOptional()
  @IsArray({ message: 'numerator must be a list.' })
  @ArrayMaxSize(3, { message: 'numerator can have at most 3 items.' })
  @IsCondition('numerator')
  numerator?: ConditionInput[];

  @IsOptional()
  @IsArray({ message: 'denominator must be a list.' })
  @ArrayMaxSize(3, { message: 'denominator can have at most 3 items.' })
  @IsCondition('denominator')
  denominator?: ConditionInput[];

  /** Ratio: what the user calls the one they wrote. */
  @IsOptional()
  @IsString({ message: 'ratioName must be a string.' })
  @MaxLength(200, { message: 'ratioName can have at most 200 characters.' })
  ratioName?: string;

  /** Ratio, combinations and gap: counts only the indigenous population of this definition; `null` or absent: everyone. */
  @IsOptional()
  @IsIn(CRITERION_IDS, { message: `criterion must be one of ${CRITERION_IDS.join(', ')}.` })
  criterion?: CriterionId | null;

  /** Ratio: per 100 (the default) or per 1000. */
  @IsOptional()
  @IsIn(MULTIPLIERS, { message: `multiplier must be one of ${MULTIPLIERS.join(', ')}.` })
  multiplier?: Multiplier;

  /** Gap: two groups between themselves (the default), or each category of `group` against the total. */
  @IsOptional()
  @IsIn(GAP_MODES, { message: `mode must be one of ${GAP_MODES.join(', ')}.` })
  mode?: GapMode;

  /** Gap in `pair`: the categories `a` and `b` of `variable`, or who meets a `criterion` and who does not. */
  @IsOptional()
  @ValidateBy(
    { name: 'isGapComparison', validator: { validate: isGapComparison } },
    { message: `compare must be { variable, a, b } or { criterion } with one of ${CRITERION_IDS.join(', ')}.` },
  )
  compare?: GapComparison;

  /** Weighted mean and gap: the measure. */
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
