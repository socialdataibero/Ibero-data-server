import { IsEmail, IsString, MinLength } from 'class-validator';
import { IsInitialPassword } from './is-initial-password.decorator.js';

export class RegisterDto {
  @IsEmail()
  email!: string;

  @IsInitialPassword()
  password!: string;

  @IsString()
  @MinLength(2)
  fullName!: string;
}
