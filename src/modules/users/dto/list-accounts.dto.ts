import { OrgRole } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, Min } from 'class-validator';

export const ACCOUNT_STATUSES = ['active', 'inactive'] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

/** `name-asc` (default) and `name-desc` by full name, `recent` newest first, `organizations-desc` most memberships first. */
export const ACCOUNT_SORTS = ['name-asc', 'name-desc', 'recent', 'organizations-desc'] as const;
export type AccountSort = (typeof ACCOUNT_SORTS)[number];

/** `?role=ADMIN&role=EDITOR` arrives as an array, `?role=ADMIN` as a string: always an array. */
const toArray = ({ value }: { value: unknown }) =>
  value === undefined || value === '' ? undefined : Array.isArray(value) ? value : [value];

/** Only the words `true` and `false`; anything else is left as is so that validation rejects it. */
const toBoolean = ({ value }: { value: unknown }) =>
  value === 'true' ? true : value === 'false' ? false : value;

/** Filters of the sysadmin's list of accounts. */
export class ListAccountsDto {
  /** Part of the name or the email, case ignored. */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  q?: string;

  @IsOptional()
  @IsIn(ACCOUNT_STATUSES)
  status?: AccountStatus;

  /** Accounts with any of these roles in some organization (in one of `organizationId`, when given). */
  @IsOptional()
  @Transform(toArray)
  @IsArray()
  @IsEnum(OrgRole, { each: true })
  role?: OrgRole[];

  /** Accounts that are members of any of these organizations. */
  @IsOptional()
  @Transform(toArray)
  @IsArray()
  @IsUUID('all', { each: true })
  organizationId?: string[];

  /** `true`: only accounts still on a temporary password; `false`: only those that chose their own. */
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  mustChangePassword?: boolean;

  @IsOptional()
  @IsIn(ACCOUNT_SORTS)
  sort?: AccountSort;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}
