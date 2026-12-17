import { Transform } from 'class-transformer';
import { IsEmail, IsEnum, IsOptional, IsString, MinLength } from 'class-validator';
import { OrgRole } from '@prisma/client';
import { IsInitialPassword } from '../../auth/dto/is-initial-password.decorator.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** A person to add to an organization. `fullName` and `password` are only for an email with no account yet. */
export class AddMemberByEmailDto {
  @Transform(trim)
  @IsEmail()
  email!: string;

  @IsEnum(OrgRole)
  role!: OrgRole;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(2)
  fullName?: string;

  /** Temporary: whoever adds the person hands it over. */
  @IsOptional()
  @IsInitialPassword()
  password?: string;
}
