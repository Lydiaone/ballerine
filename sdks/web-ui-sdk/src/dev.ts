import { Steps } from './lib/contexts/configuration';
import { flows } from './main';
import { DocumentKind, DocumentType } from './lib/contexts/app-state';
import { FlowsInitOptions } from './types/BallerineSDK';
import {
  lydiaOneLivenessSettings,
  lydiaOneSteps,
  lydiaOneTranslations,
  lydiaOneUiConfig,
} from './brands/lydia-one';

const ballerineInitConfig: FlowsInitOptions = {
  endUserInfo: { id: 'test-id' },
  translations: lydiaOneTranslations,
  uiConfig: {
    ...lydiaOneUiConfig,
    settings: { liveness: lydiaOneLivenessSettings },
    flows: {
      ['my-kyc-flow']: {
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
      ['my-kyb-flow']: {
        steps: [
          { name: Steps.Welcome, id: Steps.Welcome },
          {
            name: Steps.DocumentStart,
            id: Steps.DocumentStart,
            type: DocumentType.BUSINESS_REGISTRATION,
          },
          {
            name: Steps.DocumentPhoto,
            id: Steps.DocumentPhoto,
            type: DocumentType.BUSINESS_REGISTRATION,
          },
          {
            name: Steps.CheckDocument,
            id: Steps.CheckDocument,
            type: DocumentType.BUSINESS_REGISTRATION,
          },
          {
            name: Steps.DocumentStart,
            id: Steps.DocumentStart,
            type: DocumentType.PROOF_OF_BUSINESS_TAX_ID,
          },
          {
            name: Steps.DocumentPhoto,
            id: Steps.DocumentPhoto,
            type: DocumentType.PROOF_OF_BUSINESS_TAX_ID,
          },
          {
            name: Steps.CheckDocument,
            id: Steps.CheckDocument,
            type: DocumentType.PROOF_OF_BUSINESS_TAX_ID,
          },
          {
            name: Steps.DocumentStart,
            id: Steps.DocumentStart,
            type: DocumentType.BANK_STATEMENT,
          },
          {
            name: Steps.DocumentPhoto,
            id: Steps.DocumentPhoto,
            type: DocumentType.BANK_STATEMENT,
          },
          {
            name: Steps.CheckDocument,
            id: Steps.CheckDocument,
            type: DocumentType.BANK_STATEMENT,
          },
          {
            name: Steps.DocumentSelection,
            id: Steps.DocumentSelection,
            documentOptions: [
              { type: DocumentType.ID_CARD, kind: DocumentKind.ID_CARD },
              { type: DocumentType.DRIVERS_LICENSE, kind: DocumentKind.DRIVERS_LICENSE },
              { type: DocumentType.PASSPORT, kind: DocumentKind.PASSPORT },
              { type: DocumentType.VOTER_ID, kind: DocumentKind.VOTER_ID },
            ],
          },
          { name: Steps.DocumentPhoto, id: Steps.DocumentPhoto },
          { name: Steps.DocumentPhotoBackStart, id: Steps.DocumentPhotoBackStart },
          { name: Steps.DocumentPhotoBack, id: Steps.DocumentPhotoBack },
          { name: Steps.Loading, id: Steps.Loading },
          { name: Steps.Final, id: Steps.Final },
        ],
      },
    },
  },
  metricsConfig: {
    enabled: true,
  },
  backendConfig: {
    auth: {
      authorizationHeader: 'Bearer 12345678-1234-1234-1234-123456789000',
    },
  },
};

console.log(ballerineInitConfig);

void flows.init(ballerineInitConfig).then(() => {
  void flows.mount({
    flowName: 'my-kyc-flow',
    useModal: true,
  });
});
