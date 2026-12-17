import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsString, MinLength } from 'class-validator';
import { IsInitialPassword } from '../../auth/dto/is-initial-password.decorator.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** A person by email. `fullName` and `password` are only used when the email has no account yet. */
export class PersonDto {
  @Transform(trim)
  @IsEmail()
  email!: string;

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
