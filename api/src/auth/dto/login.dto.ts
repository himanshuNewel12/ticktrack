import { Transform } from 'class-transformer';
import { IsEmail, IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';

export class LoginDto {
  /**
   * Email address used to sign in to the account.
   * @example "user@example.com"
   */
  @Transform(({ value }) => (typeof value === 'string' ? value.toLowerCase().trim() : value))
  @IsEmail()
  @IsNotEmpty()
  @MaxLength(254)
  email: string;

  /**
   * Account password used for authentication.
   * @example "S3cureP@ss"
   */
  @IsString()
  @IsNotEmpty()
  @MinLength(4)
  @MaxLength(128)
  password: string;
}
