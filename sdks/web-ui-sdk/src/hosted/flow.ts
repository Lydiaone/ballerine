// The KYC flow that a verification link opens.
import { DocumentKind, DocumentType } from '../lib/contexts/app-state';
import { Steps } from '../lib/contexts/configuration';
import { FlowsInitOptions } from '../types/BallerineSDK';
import {
  lydiaOneLivenessSettings,
  lydiaOneSteps,
  lydiaOneTranslations,
  lydiaOneUiConfig,
} from '../brands/lydia-one';

export const FLOW_NAME = 'kyc';

export const getFlowOptions = ({
  apiUrl,
  token,
}: {
  apiUrl: string;
  token: string | null;
}): FlowsInitOptions => ({
  // The backend identifies the end user by the link's token.
  endUserInfo: { id: '' },
  translations: lydiaOneTranslations,
  uiConfig: {
    ...lydiaOneUiConfig,
    settings: { liveness: lydiaOneLivenessSettings },
    flows: {
      // The SDK's built-in flow is not used here. Left with its steps, the SDK would fetch that
      // flow's welcome image from Ballerine's CDN every time the page starts.
      default: { steps: [] },
      [FLOW_NAME]: {
        steps: [
          { name: Steps.Welcome, id: Steps.Welcome, ...lydiaOneSteps[Steps.Welcome] },
          // The liveness check takes the selfie, so it replaces the three selfie steps.
          {
            name: Steps.SelfieLiveness,
            id: Steps.SelfieLiveness,
            ...lydiaOneSteps[Steps.SelfieLiveness],
          },
          {
            name: Steps.DocumentSelection,
            id: Steps.DocumentSelection,
            ...lydiaOneSteps[Steps.DocumentSelection],
            documentOptions: [
              { type: DocumentType.ID_CARD, kind: DocumentKind.ID_CARD },
              { type: DocumentType.DRIVERS_LICENSE, kind: DocumentKind.DRIVERS_LICENSE },
              { type: DocumentType.PASSPORT, kind: DocumentKind.PASSPORT },
              { type: DocumentType.VOTER_ID, kind: DocumentKind.VOTER_ID },
            ],
          },
          // Auto-capturing document photos; the check steps let the user review or retake.
          {
            name: Steps.DocumentScan,
            id: Steps.DocumentScan,
            ...lydiaOneSteps[Steps.DocumentScan],
          },
          {
            name: Steps.CheckDocument,
            id: Steps.CheckDocument,
            ...lydiaOneSteps[Steps.CheckDocument],
          },
          {
            name: Steps.DocumentPhotoBackStart,
            id: Steps.DocumentPhotoBackStart,
            ...lydiaOneSteps[Steps.DocumentPhotoBackStart],
          },
          {
            name: Steps.DocumentScanBack,
            id: Steps.DocumentScanBack,
            ...lydiaOneSteps[Steps.DocumentScanBack],
          },
          {
            name: Steps.CheckDocumentPhotoBack,
            id: Steps.CheckDocumentPhotoBack,
            ...lydiaOneSteps[Steps.CheckDocumentPhotoBack],
          },
          { name: Steps.Loading, id: Steps.Loading, ...lydiaOneSteps[Steps.Loading] },
          { name: Steps.Final, id: Steps.Final, ...lydiaOneSteps[Steps.Final] },
        ],
      },
    },
  },
  // The metrics pixel reports each flow to a Ballerine server; end users' visits stay with us.
  metricsConfig: { enabled: false },
  backendConfig: {
    baseUrl: apiUrl,
    auth: { authorizationHeader: token ? `Bearer ${token}` : '' },
  },
});
