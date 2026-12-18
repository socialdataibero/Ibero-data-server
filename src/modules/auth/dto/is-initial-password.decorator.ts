import { applyDecorators } from '@nestjs/common';
import { IsString, Matches, MinLength } from 'class-validator';

/** Rules for a new password: the one an account is created or reset with, and the one its owner chooses. */
export function IsInitialPassword(): PropertyDecorator {
  return applyDecorators(
    IsString(),
    MinLength(10),
    Matches(/^(?=.*[A-Za-z])(?=.*\d)/, { message: '$property must contain at least one letter and one digit.' }),
    Matches(/^(?!(?:password123|password1234|1234567890|qwerty12345|letmein1234|admin12345)$)/i, {
      message: '$property is too common.',
    }),
  );
}
