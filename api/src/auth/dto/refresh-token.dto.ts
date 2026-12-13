import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

export class RefreshTokenDto {
  /** Refresh token from the login (or previous refresh) response. Optional when cookies are used. */
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  refresh_token?: string;
}

export class LogoutDto extends RefreshTokenDto {
  /** Also sign out every other device of this user. */
  @IsOptional()
  @IsBoolean()
  allDevices?: boolean;
}
