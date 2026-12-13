import { IsOptional, IsString, MaxLength } from 'class-validator';

export class UpdatePushTokenDto {
  /** Expo push token, e.g. ExponentPushToken[xxxx]. Null or empty clears it. */
  @IsOptional()
  @IsString()
  @MaxLength(256)
  pushToken?: string | null;
}
