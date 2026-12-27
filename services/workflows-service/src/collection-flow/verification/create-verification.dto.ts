import { ApiProperty } from '@nestjs/swagger';
import {
  IsEmail,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { MAX_LINK_TTL_MINUTES, MIN_LINK_TTL_MINUTES } from './verification.consts';

// A name is shown to reviewers. It holds no ":" or "/" (the back office shows an address as a
// link), no markup and no control characters.
// eslint-disable-next-line no-control-regex
const NAME_PATTERN = /^[^:/\\<>\u0000-\u001f\u007f]*$/;
const NAME_MESSAGE = (field: string) => `${field} cannot hold : / \\ < > or control characters`;

// No colon: an id such as https:example.com would be taken for a link where it is shown.
export const USER_ID_PATTERN = /^[A-Za-z0-9._@|+-]{1,128}$/;
const USER_ID_MESSAGE = 'userId must be 1 to 128 letters, digits or . _ @ | + -';

export class UserIdQueryDto {
  @ApiProperty({ required: true, type: String, description: 'Your own id of the person.' })
  @IsString()
  @Matches(USER_ID_PATTERN, { message: USER_ID_MESSAGE })
  userId!: string;
}

export class LinkOptionsDto {
  @ApiProperty({
    required: false,
    type: Number,
    default: 1440,
    description: 'How long the link works, in minutes: from 5 minutes to 7 days.',
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_LINK_TTL_MINUTES)
  @Max(MAX_LINK_TTL_MINUTES)
  linkTtlMinutes?: number;
}

export class CreateVerificationDto extends LinkOptionsDto {
  @ApiProperty({
    required: true,
    type: String,
    description: 'Your own id of the person. One person can have one open verification.',
  })
  @IsString()
  @Matches(USER_ID_PATTERN, { message: USER_ID_MESSAGE })
  userId!: string;

  @ApiProperty({ required: false, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  @Matches(NAME_PATTERN, { message: NAME_MESSAGE('firstName') })
  firstName?: string;

  @ApiProperty({ required: false, type: String })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  @Matches(NAME_PATTERN, { message: NAME_MESSAGE('lastName') })
  lastName?: string;

  @ApiProperty({ required: false, type: String })
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @ApiProperty({
    required: false,
    type: String,
    description:
      'Where the page sends the person after they hand in the verification, for example a deep link into your app. Must be under an address listed in KYC_RETURN_URL_ALLOWLIST.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  returnUrl?: string;
}
