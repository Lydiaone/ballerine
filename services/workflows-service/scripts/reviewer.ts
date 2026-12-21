/**
 * Manages the accounts reviewers sign in to the Back Office with. Run it on the server, in the
 * backend's container, where the database and FILE_ENCRYPTION_KEYS are:
 *
 *   node dist/scripts/reviewer.js list
 *   node dist/scripts/reviewer.js add <email> --first-name <name> --last-name <name> [--project <id>]
 *   node dist/scripts/reviewer.js reset <email>      new password and new two-factor secret
 *   node dist/scripts/reviewer.js unlock <email>     after too many failed sign-ins
 *   node dist/scripts/reviewer.js sign-out <email>   ends their sessions on every device
 *   node dist/scripts/reviewer.js disable <email>
 *   node dist/scripts/reviewer.js enable <email>
 *
 * `add` and `reset` print a password and a two-factor secret once; nothing else keeps them in a
 * readable form. Hand them to the reviewer in person or through a channel they alone can read.
 */
import { randomBytes } from 'node:crypto';
import { PrismaClient, UserStatus } from '@prisma/client';
import { hash } from 'bcrypt';
import { generateTotpSecret, toOtpauthUri } from '../src/auth/two-factor/totp';
import { sealTwoFactorSecret } from '../src/auth/two-factor/two-factor-secret';
import { isTwoFactorRequired } from '../src/auth/two-factor/sign-in-policy';
import { getFileEncryptionKeys } from '../src/providers/file/file-encryption';

const ISSUER = 'KYC Back Office';
const USAGE = `Usage:
  reviewer list
  reviewer add <email> --first-name <name> --last-name <name> [--project <id>]
  reviewer reset <email>
  reviewer unlock <email>
  reviewer sign-out <email>
  reviewer disable <email>
  reviewer enable <email>`;

class UsageError extends Error {}

const parse = (args: string[]) => {
  const [command, ...rest] = args;
  const positional: string[] = [];
  const options: Record<string, string> = {};

  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index]!;

    if (arg.startsWith('--')) {
      const value = rest[index + 1];

      if (value === undefined || value.startsWith('--')) {
        throw new UsageError(`${arg} needs a value`);
      }

      options[arg.slice(2)] = value;
      index++;
    } else {
      positional.push(arg);
    }
  }

  return { command, positional, options };
};

const saltRounds = () => {
  const value = process.env.BCRYPT_SALT?.trim();

  if (!value) return 10;

  return /^\d+$/.test(value) ? Number(value) : value;
};

// 24 characters from 18 random bytes: about 144 bits, nothing to guess.
const newPassword = () => randomBytes(18).toString('base64url');

const printSecrets = (email: string, password: string, secret: string) => {
  console.log(`
Give these to ${email} once, and do not keep a copy:

  Password:          ${password}
  Two-factor secret: ${secret}

In the authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, ...) add an
account by entering the secret by hand, or turn this address into a QR code on a trusted machine:

  ${toOtpauthUri({ issuer: ISSUER, account: email, secret })}

To sign in, type the password and then the 6-digit code from the app straight after it, without a
space, in the password field.
`);
};

const findUser = async (client: PrismaClient, email: string | undefined) => {
  if (!email) throw new UsageError('Name the reviewer by their email');

  const user = await client.user.findUnique({ where: { email }, select: { id: true } });

  if (!user) throw new UsageError(`No account has the email ${email}`);

  return user;
};

const credentialsFor = async (userId: string) => {
  const password = newPassword();
  const secret = generateTotpSecret();

  return {
    password,
    secret,
    data: {
      password: await hash(password, saltRounds()),
      twoFactorSecret: sealTwoFactorSecret(userId, secret),
      twoFactorLastStep: null,
      failedLoginCount: 0,
      lockedUntil: null,
    },
  };
};

const pickProject = async (client: PrismaClient, projectId: string | undefined) => {
  if (projectId) {
    const project = await client.project.findUnique({ where: { id: projectId } });

    if (!project) throw new UsageError(`No project has the id ${projectId}`);

    return project.id;
  }

  const projects = await client.project.findMany({ select: { id: true, name: true }, take: 50 });

  if (projects.length === 1) return projects[0]!.id;

  throw new UsageError(
    `Name the project with --project; there are ${projects.length}:\n` +
      projects.map(({ id, name }) => `  ${id}  ${name}`).join('\n'),
  );
};

const run = async (client: PrismaClient, args: string[]) => {
  const { command, positional, options } = parse(args);
  const [email] = positional;

  switch (command) {
    case 'list': {
      const users = await client.user.findMany({
        select: {
          email: true,
          firstName: true,
          lastName: true,
          status: true,
          twoFactorSecret: true,
          lockedUntil: true,
          lastActiveAt: true,
        },
        orderBy: { email: 'asc' },
      });
      const now = new Date();

      for (const user of users) {
        const notes = [
          user.status,
          user.twoFactorSecret ? 'two-factor set up' : 'NO two-factor: cannot sign in',
          ...(user.lockedUntil && user.lockedUntil > now
            ? [`locked until ${user.lockedUntil.toISOString()}`]
            : []),
          ...(user.lastActiveAt ? [`last active ${user.lastActiveAt.toISOString()}`] : []),
        ];

        console.log(`${user.email}  (${user.firstName} ${user.lastName})  ${notes.join(', ')}`);
      }

      return;
    }

    case 'add': {
      const firstName = options['first-name']?.trim();
      const lastName = options['last-name']?.trim();

      if (!email || !email.includes('@')) throw new UsageError("Give the reviewer's email");

      if (!firstName || !lastName) throw new UsageError('Give --first-name and --last-name');

      if (await client.user.findUnique({ where: { email }, select: { id: true } })) {
        throw new UsageError(`An account with the email ${email} exists already`);
      }

      const projectId = await pickProject(client, options.project);
      // Made first with a password nobody knows, since the secret is bound to the account's id.
      const user = await client.user.create({
        data: {
          email,
          firstName,
          lastName,
          password: await hash(newPassword(), saltRounds()),
          roles: ['user'],
          userToProjects: { create: { projectId } },
        },
        select: { id: true },
      });
      const { password, secret, data } = await credentialsFor(user.id);

      await client.user.update({ where: { id: user.id }, data });
      printSecrets(email, password, secret);

      return;
    }

    case 'reset': {
      const user = await findUser(client, email);
      const { password, secret, data } = await credentialsFor(user.id);

      await client.user.update({
        where: { id: user.id },
        data: { ...data, sessionVersion: { increment: 1 } },
      });
      console.log('Their old password, authenticator entry and sessions no longer work.');
      printSecrets(email!, password, secret);

      return;
    }

    case 'unlock': {
      const user = await findUser(client, email);

      await client.user.update({
        where: { id: user.id },
        data: { failedLoginCount: 0, lockedUntil: null },
      });
      console.log(`${email} can sign in again.`);

      return;
    }

    case 'sign-out': {
      const user = await findUser(client, email);

      await client.user.update({
        where: { id: user.id },
        data: { sessionVersion: { increment: 1 } },
      });
      console.log(`Every session of ${email} has ended.`);

      return;
    }

    case 'disable':
    case 'enable': {
      const user = await findUser(client, email);
      const status = command === 'disable' ? UserStatus.Blocked : UserStatus.Active;

      await client.user.update({
        where: { id: user.id },
        data: { status, sessionVersion: { increment: 1 } },
      });
      console.log(`${email} is ${command === 'disable' ? 'disabled' : 'enabled'}.`);

      return;
    }

    default:
      throw new UsageError(command ? `Unknown command: ${command}` : 'Name a command');
  }
};

const main = async () => {
  // A two-factor secret kept unencrypted would be readable from any copy of the database. This
  // also throws when FILE_ENCRYPTION_KEYS is malformed.
  const keys = getFileEncryptionKeys(process.env);

  if (!keys.length && process.env.ALLOW_UNENCRYPTED_FILES !== 'true') {
    throw new UsageError(
      'FILE_ENCRYPTION_KEYS is not set: two-factor secrets would be stored unencrypted',
    );
  }

  if (!isTwoFactorRequired()) {
    console.warn('ALLOW_LOGIN_WITHOUT_TWO_FACTOR is set: a password alone signs in here.');
  }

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
