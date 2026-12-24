/**
 * Sets up a new server's database for identity verification: the customer (the product whose
 * users are verified), its project, the verification workflow and the Back Office's list of
 * verifications. Run it once, on the server, in the backend's container:
 *
 *   node dist/scripts/kyc-setup.js init --name <product name> [--webhook-url <https address>]
 *   node dist/scripts/kyc-setup.js show
 *   node dist/scripts/kyc-setup.js webhook <https address>   where signed results are sent
 *   node dist/scripts/kyc-setup.js new-api-key                the old key stops working
 *   node dist/scripts/kyc-setup.js new-signing-secret         the old secret stops verifying
 *
 * `init`, `new-api-key` and `new-signing-secret` print a secret once; the database keeps the API
 * key only as a hash. Put them straight into the product's own secret settings.
 *
 * The demo seed (scripts/seed.ts) must never run on a real server: it makes accounts with known
 * passwords.
 */
import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { PrismaClient } from '@prisma/client';
import { hashKey } from '../src/customer/api-key/utils';
import { buildKycLinkWorkflowDefinition } from '../src/collection-flow/verification/kyc-link-workflow-definition';
import { KYC_LINK_WORKFLOW_ID } from '../src/collection-flow/verification/verification.consts';
import { STATUS_CHANGED_EVENT } from '../src/collection-flow/verification/notifications/verification-notification';
import { SECRET_FIELD } from '../src/collection-flow/verification/notifications/verification-notifications.service';
import {
  DeliveryError,
  isLocalDestinationAllowed,
  isPublicAddress,
  toDestination,
} from '../src/collection-flow/verification/notifications/webhook-destination';
import {
  buildIdentityVerificationsFilterQuery,
  IDENTITY_VERIFICATIONS_FILTER_NAME,
} from './filters';

const USAGE = `Usage:
  kyc-setup init --name <product name> [--webhook-url <https address>]
  kyc-setup show
  kyc-setup webhook <https address>
  kyc-setup new-api-key
  kyc-setup new-signing-secret`;

class UsageError extends Error {}

// The options and number of other arguments each command takes; anything else is refused, so a
// mistyped option is not silently ignored.
const COMMANDS: Record<string, { options: string[]; arguments: number }> = {
  init: { options: ['name', 'webhook-url'], arguments: 0 },
  show: { options: [], arguments: 0 },
  webhook: { options: [], arguments: 1 },
  'new-api-key': { options: [], arguments: 0 },
  'new-signing-secret': { options: [], arguments: 0 },
};

const parse = (args: string[]) => {
  const [command, ...rest] = args;
  const spec = command ? COMMANDS[command] : undefined;

  if (!spec) throw new UsageError(command ? `Unknown command: ${command}` : 'Name a command');

  const positional: string[] = [];
  const options: Record<string, string> = {};

  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index]!;

    if (arg.startsWith('--')) {
      const value = rest[index + 1];

      if (value === undefined || value.startsWith('--'))
        throw new UsageError(`${arg} needs a value`);

      if (!spec.options.includes(arg.slice(2))) {
        throw new UsageError(`${command} has no option ${arg}`);
      }

      options[arg.slice(2)] = value;
      index++;
    } else {
      positional.push(arg);
    }
  }

  if (positional.length !== spec.arguments) {
    throw new UsageError(`${command} takes ${spec.arguments || 'no'} argument(s) besides options`);
  }

  return { command, positional, options };
};

// 32 random bytes: nothing to guess. The API key is checked against its hash on every call.
const newApiKey = () => randomBytes(32).toString('base64url');
const newSigningSecret = () => randomBytes(32).toString('hex');

const REASONS: Record<string, string> = {
  'invalid-address': 'it is not an address',
  'address-not-https': 'it must be https',
  'address-with-credentials': 'it must not hold a user name or password',
  'private-address': 'it is a private network address, which results are never sent to',
};

/**
 * The subscription for an address, checked as delivery checks it: the address itself, and,
 * unless KYC_WEBHOOK_ALLOW_LOCAL is on, every address its name resolves to now.
 */
const subscriptionsFor = async (address: string | undefined) => {
  if (!address) return undefined;

  const refuse = (reason: string): never => {
    throw new UsageError(`Results cannot be sent to ${address}: ${reason}`);
  };
  const allowLocal = isLocalDestinationAllowed();
  let url: URL;

  try {
    url = toDestination(address, allowLocal);
  } catch (error) {
    const code = error instanceof DeliveryError ? error.code : 'invalid-address';

    return refuse(REASONS[code] ?? code);
  }

  if (!allowLocal) {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    let addresses: string[];

    try {
      addresses = (await lookup(host, { all: true })).map(entry => entry.address);
    } catch {
      return refuse(`its name, ${host}, does not resolve`);
    }

    if (!addresses.length || !addresses.every(isPublicAddress)) refuse(REASONS['private-address']!);
  }

  return [{ type: 'webhook', url: address, events: [STATUS_CHANGED_EVENT] }];
};

/** An address without its query, which may hold a token. */
const describeAddress = (value: unknown) => {
  try {
    const url = new URL(String(value));

    return `${url.origin}${url.pathname}${url.search ? '?...' : ''}`;
  } catch {
    return 'an unreadable address';
  }
};

/** The customer the verification workflow belongs to: there is one per server. */
const findSetup = async (client: PrismaClient) => {
  const definition = await client.workflowDefinition.findUnique({
    where: { id: KYC_LINK_WORKFLOW_ID },
    select: { projectId: true },
  });

  if (!definition?.projectId) return undefined;

  const project = await client.project.findUnique({
    where: { id: definition.projectId },
    include: { customer: true },
  });

  return project ?? undefined;
};

const requireSetup = async (client: PrismaClient) => {
  const setup = await findSetup(client);

  if (!setup) throw new UsageError('Nothing is set up yet: run init first');

  return setup;
};

const printApiKey = (apiKey: string) =>
  console.log(`
API key (the product's server sends it as "Authorization: Bearer <key>"):

  ${apiKey}
`);

const printSigningSecret = (secret: string) =>
  console.log(`
Signing secret (the product checks the X-Verification-Signature header of each result with it):

  ${secret}
`);

const run = async (client: PrismaClient, args: string[]) => {
  const { command, positional, options } = parse(args);

  switch (command) {
    case 'init': {
      const displayName = options.name?.trim();

      if (!displayName) throw new UsageError('Name the product with --name');

      // The stored files' folder in the bucket is named after it: letters, digits and dashes.
      const name = displayName
        .normalize('NFKD')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');

      if (!name) throw new UsageError('The product name needs at least one letter or digit');

      if (await findSetup(client)) {
        throw new UsageError('This database is already set up: see show');
      }

      const subscriptions = await subscriptionsFor(options['webhook-url']);
      const apiKey = newApiKey();
      const signingSecret = newSigningSecret();
      const hashedKey = await hashKey(apiKey);

      const { customerId, projectId } = await client.$transaction(async tx => {
        const customer = await tx.customer.create({
          data: {
            name,
            displayName,
            logoImageUri: '',
            customerStatus: 'active',
            ...(subscriptions && { subscriptions }),
            authenticationConfiguration: {
              [SECRET_FIELD]: signingSecret,
              // Ballerine's older webhooks send this one in clear text; they are not used here.
              webhookSharedSecret: randomBytes(32).toString('hex'),
            },
            apiKeys: { create: { hashedKey } },
          },
        });
        const project = await tx.project.create({
          data: { name: displayName, customerId: customer.id },
        });

        await tx.workflowDefinition.create({ data: buildKycLinkWorkflowDefinition(project.id) });
        await tx.filter.create({
          data: {
            name: IDENTITY_VERIFICATIONS_FILTER_NAME,
            entity: 'individuals',
            projectId: project.id,
            query: buildIdentityVerificationsFilterQuery(KYC_LINK_WORKFLOW_ID),
          },
        });

        return { customerId: customer.id, projectId: project.id };
      });

      console.log(`Set up ${displayName}: customer ${customerId}, project ${projectId}.`);

      printApiKey(apiKey);
      printSigningSecret(signingSecret);

      if (!subscriptions) {
        console.log('No address for results yet: add one with the webhook command.');
      }

      console.log('Add reviewers with: node dist/scripts/reviewer.js add <email> ...');

      return;
    }

    case 'show': {
      const setup = await requireSetup(client);
      // Listed by id, which is what the audit log names a key by. The keys themselves are not
      // kept, only their hashes, so nothing here can be used as a key.
      const keys = await client.apiKey.findMany({
        where: { customerId: setup.customerId },
        select: { id: true, createdAt: true, deletedAt: true, validUntil: true },
        orderBy: { createdAt: 'asc' },
      });
      const day = (date: Date) => date.toISOString().slice(0, 10);
      const describeKey = (key: (typeof keys)[number]) => {
        if (key.deletedAt) return `replaced ${day(key.deletedAt)}`;

        if (key.validUntil) {
          return key.validUntil > new Date()
            ? `in use until ${day(key.validUntil)}`
            : `ended ${day(key.validUntil)}`;
        }

        return 'in use';
      };
      const inUse = keys.filter(key => describeKey(key).startsWith('in use')).length;
      const subscriptions = setup.customer.subscriptions;
      const address = Array.isArray(subscriptions)
        ? (subscriptions as Array<{ url?: string }>)
            .map(entry => describeAddress(entry.url))
            .join(', ')
        : '';

      console.log(`Product:          ${setup.customer.displayName} (customer ${setup.customerId})
Project:          ${setup.name} (${setup.id})
API keys:         ${inUse} in use
Results sent to:  ${address || 'nowhere yet'}`);

      if (keys.length) {
        console.log(`
Key ids, as the audit log names the key behind a read or a deletion:
${keys.map(key => `  ${key.id}  made ${day(key.createdAt)}, ${describeKey(key)}`).join('\n')}`);
      }

      return;
    }

    case 'webhook': {
      const setup = await requireSetup(client);
      const subscriptions = await subscriptionsFor(positional[0]);

      if (!subscriptions) throw new UsageError('Give the https address results are sent to');

      await client.customer.update({ where: { id: setup.customerId }, data: { subscriptions } });
      console.log(`Results are sent to ${describeAddress(positional[0])}.`);

      return;
    }

    case 'new-api-key': {
      const setup = await requireSetup(client);
      const apiKey = newApiKey();
      const hashedKey = await hashKey(apiKey);

      // The old keys are marked deleted, as the backend's own key handling does, not removed.
      await client.$transaction([
        client.apiKey.updateMany({
          where: { customerId: setup.customerId, deletedAt: null },
          data: { deletedAt: new Date() },
        }),
        client.apiKey.create({ data: { customerId: setup.customerId, hashedKey } }),
      ]);
      console.log('The old API key no longer works.');
      printApiKey(apiKey);

      return;
    }

    case 'new-signing-secret': {
      const setup = await requireSetup(client);
      const signingSecret = newSigningSecret();
      const current = setup.customer.authenticationConfiguration;

      await client.customer.update({
        where: { id: setup.customerId },
        data: {
          authenticationConfiguration: {
            ...(current && typeof current === 'object' && !Array.isArray(current) ? current : {}),
            [SECRET_FIELD]: signingSecret,
          },
        },
      });
      console.log('Results are signed with the new secret from now on.');
      printSigningSecret(signingSecret);

      return;
    }

    default:
      throw new UsageError(command ? `Unknown command: ${command}` : 'Name a command');
  }
};

const main = async () => {
  const client = new PrismaClient();

  try {
    await run(client, process.argv.slice(2));
  } finally {
    await client.$disconnect();
  }
};

main().catch(error => {
  if (error instanceof UsageError) {
    console.error(`${error.message}\n\n${USAGE}`);
  } else {
    console.error(error instanceof Error ? error.message : error);
  }

  process.exit(1);
});
