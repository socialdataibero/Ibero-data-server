import { IsEmail, IsString, MinLength, Matches } from 'class-validator';

export class RegisterDto {
  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(10)
  @Matches(/^(?=.*[A-Za-z])(?=.*\d)/, { message: 'password must contain at least one letter and one digit.' })
  @Matches(/^(?!(?:password123|password1234|1234567890|qwerty12345|letmein1234|admin12345)$)/i, { message: 'password is too common.' })
  password!: string;

  @IsString()
  @MinLength(2)
  fullName!: string;
}
