import { toVerificationStatus } from './verification.consts';

describe('toVerificationStatus', () => {
  it.each([
    ['awaiting_capture', 'pending'],
    ['manual_review', 'submitted'],
    ['revision', 'resubmission_requested'],
    ['approved', 'approved'],
    ['rejected', 'rejected'],
    ['automatic_checks', 'submitted'],
    // A state added later between handing in and a decision.
    ['some_later_state', 'submitted'],
  ])('reports a case in %s as %s', (state, status) => {
    expect(toVerificationStatus(state)).toBe(status);
  });
});
