import { CanActivate, Injectable, NotFoundException, UseGuards } from '@nestjs/common';

/**
 * The business-onboarding (KYB) collection flow lets the holder of an end-user token write
 * freely into its case, its end user and its business, send any workflow event, and read the
 * customer's configuration. A security review found that this allows, among other things,
 * approving one's own case and changing other people's records. The identity-verification page
 * (sdks/web-ui-sdk/src/hosted) needs none of it, so these endpoints answer 404 unless
 * KYB_COLLECTION_FLOW_ENABLED=true. Do not switch them on for a system that holds real people's
 * data before those findings are fixed.
 */
export const isKybCollectionFlowEnabled = () => process.env.KYB_COLLECTION_FLOW_ENABLED === 'true';

@Injectable()
export class KybCollectionFlowGuard implements CanActivate {
  canActivate() {
    if (!isKybCollectionFlowEnabled()) {
      throw new NotFoundException();
    }

    return true;
  }
}

export const UseKybCollectionFlowGuard = () => UseGuards(KybCollectionFlowGuard);
