/**
 * Whether reviewers must give a code from their authenticator app to sign in. They must, unless
 * ALLOW_LOGIN_WITHOUT_TWO_FACTOR=true, which is for a developer machine and the local demo: it is
 * refused where real people's data is (ENVIRONMENT_NAME production, staging or sandbox).
 */
const PROTECTED_ENVIRONMENTS = ['production', 'staging', 'sandbox'];

export const isProtectedEnvironment = (processEnv: NodeJS.ProcessEnv = process.env) =>
  PROTECTED_ENVIRONMENTS.includes(processEnv.ENVIRONMENT_NAME?.trim() ?? '');

export const isTwoFactorRequired = (processEnv: NodeJS.ProcessEnv = process.env) =>
  processEnv.ALLOW_LOGIN_WITHOUT_TWO_FACTOR !== 'true';

export const assertSignInSafe = (processEnv: NodeJS.ProcessEnv) => {
  if (isTwoFactorRequired(processEnv)) return;

  if (isProtectedEnvironment(processEnv)) {
    throw new Error(
      `ALLOW_LOGIN_WITHOUT_TWO_FACTOR is for a developer machine, not ENVIRONMENT_NAME=${processEnv.ENVIRONMENT_NAME}`,
    );
  }

  console.warn('ALLOW_LOGIN_WITHOUT_TWO_FACTOR: reviewers sign in with a password alone');
};
