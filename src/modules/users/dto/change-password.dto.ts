import { IsString, MinLength } from 'class-validator';
import { IsInitialPassword } from '../../auth/dto/is-initial-password.decorator.js';

export class ChangePasswordDto {
  @IsString({ message: 'currentPassword must be a string.' })
  @MinLength(1, { message: 'currentPassword must not be empty.' })
  currentPassword!: string;

  /** The same rules as a new account's: 10+ characters with a letter and a digit. */
  @IsInitialPassword()
  newPassword!: string;
}
