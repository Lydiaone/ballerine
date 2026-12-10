import { NotFoundException } from '@nestjs/common';

import { KybCollectionFlowGuard } from './kyb-collection-flow.guard';

describe('KybCollectionFlowGuard', () => {
  const original = process.env.KYB_COLLECTION_FLOW_ENABLED;

  afterEach(() => {
    if (original === undefined) {
      delete process.env.KYB_COLLECTION_FLOW_ENABLED;
    } else {
      process.env.KYB_COLLECTION_FLOW_ENABLED = original;
    }
  });

  it.each([undefined, '', 'false', '1', 'TRUE'])(
    'answers "not found" when the setting is %p',
    value => {
      if (value === undefined) {
        delete process.env.KYB_COLLECTION_FLOW_ENABLED;
      } else {
        process.env.KYB_COLLECTION_FLOW_ENABLED = value;
      }

      expect(() => new KybCollectionFlowGuard().canActivate()).toThrow(NotFoundException);
    },
  );

  it('lets requests through when the setting is "true"', () => {
    process.env.KYB_COLLECTION_FLOW_ENABLED = 'true';

    expect(new KybCollectionFlowGuard().canActivate()).toBe(true);
  });
});
