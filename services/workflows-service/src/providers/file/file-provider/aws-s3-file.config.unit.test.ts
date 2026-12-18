import { AwsS3FileConfig } from './aws-s3-file.config';

describe('AwsS3FileConfig.getEncryption', () => {
  it('encrypts with the configured KMS key', () => {
    expect(AwsS3FileConfig.getEncryption({ AWS_S3_KMS_KEY_ID: ' key-1 ' })).toEqual({
      ServerSideEncryption: 'aws:kms',
      SSEKMSKeyId: 'key-1',
      BucketKeyEnabled: true,
    });
  });

  it("leaves it to the bucket's own encryption without one", () => {
    expect(AwsS3FileConfig.getEncryption({})).toEqual({});
    expect(AwsS3FileConfig.getEncryption({ AWS_S3_KMS_KEY_ID: '' })).toEqual({});
  });
});

describe('AwsS3FileConfig with storage other than Amazon S3', () => {
  const bucket = {
    AWS_S3_BUCKET_NAME: 'photos',
    AWS_REGION: 'us-east-1',
    AWS_S3_BUCKET_KEY: 'id',
    AWS_S3_BUCKET_SECRET: 'secret',
  };
  const endpoint = { AWS_S3_ENDPOINT: 'https://fra1.digitaloceanspaces.com' };
  const keys = { FILE_ENCRYPTION_KEYS: `a:${Buffer.alloc(32, 7).toString('base64')}` };

  it('sends files to the configured address, and to Amazon without one', () => {
    expect(AwsS3FileConfig.fetchClientConfig({ ...bucket, ...endpoint })).toMatchObject({
      endpoint: 'https://fra1.digitaloceanspaces.com',
    });
    expect(
      AwsS3FileConfig.fetchClientConfig({ ...bucket, AWS_S3_ENDPOINT: '' }),
    ).not.toHaveProperty('endpoint');
  });

  it.each(['http://fra1.digitaloceanspaces.com', 'fra1.digitaloceanspaces.com', 'ftp://x.example'])(
    'refuses the address %s',
    address => {
      expect(() => AwsS3FileConfig.getEndpoint({ AWS_S3_ENDPOINT: address })).toThrow('https');
    },
  );

  it('accepts complete settings, and no encryption only where that is asked for', () => {
    const allowed = { ALLOW_UNENCRYPTED_FILES: 'true' };

    expect(() => AwsS3FileConfig.assertSafe({ ...bucket, ...endpoint, ...keys })).not.toThrow();
    expect(() => AwsS3FileConfig.assertSafe({ ...bucket, ...keys })).not.toThrow();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(() => AwsS3FileConfig.assertSafe(allowed)).not.toThrow();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('unencrypted'));
    jest.restoreAllMocks();
  });

  it('refuses storing unencrypted in a bucket, even if allowed', () => {
    expect(() =>
      AwsS3FileConfig.assertSafe({ ...bucket, ALLOW_UNENCRYPTED_FILES: 'true' }),
    ).toThrow('not with a bucket');
  });

  it.each([
    ['nothing', {}],
    ['a bucket and no key', bucket],
    ['another provider and no key', { ...bucket, ...endpoint }],
    ['a key left empty', { ...bucket, FILE_ENCRYPTION_KEYS: ' ' }],
  ])('refuses to start with %s', (_, settings) => {
    expect(() => AwsS3FileConfig.assertSafe(settings)).toThrow('FILE_ENCRYPTION_KEYS is not set');
  });

  it.each(Object.keys(bucket))('refuses to start without %s', name => {
    expect(() => AwsS3FileConfig.assertSafe({ ...bucket, ...keys, [name]: '' })).toThrow(name);
  });

  it("refuses Amazon's key service together with another provider", () => {
    expect(() =>
      AwsS3FileConfig.assertSafe({ ...bucket, ...endpoint, ...keys, AWS_S3_KMS_KEY_ID: 'k' }),
    ).toThrow('Amazon S3 only');
  });
});
