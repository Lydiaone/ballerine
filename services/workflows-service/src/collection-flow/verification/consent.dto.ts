import { IsString, Matches } from 'class-validator';

import { CONSENT_VERSION_PATTERN } from './consent';

export class ConsentDto {
  /** Which wording of the consent the person agreed to. */
  @IsString()
  @Matches(CONSENT_VERSION_PATTERN, { message: 'version is not a version of the consent' })
  version!: string;
}
