import { IsInitialPassword } from '../../auth/dto/is-initial-password.decorator.js';

/** A temporary password the sysadmin writes and hands over. */
export class ResetPasswordDto {
  @IsInitialPassword()
  password!: string;
}
