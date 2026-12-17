import { applyDecorators } from '@nestjs/common';
import { IsString, Matches, MinLength } from 'class-validator';

/** Rules for the password an account is created with. The property has to be called `password`. */
export function IsInitialPassword(): PropertyDecorator {
  return applyDecorators(
    IsString(),
    MinLength(10),
    Matches(/^(?=.*[A-Za-z])(?=.*\d)/, { message: 'password must contain at least one letter and one digit.' }),
    Matches(/^(?!(?:password123|password1234|1234567890|qwerty12345|letmein1234|admin12345)$)/i, {
      message: 'password is too common.',
    }),
  );
}
