import {
  CopyObjectCommand,
  HeadObjectCommand,
  NoSuchKey,
  NotFound,
} from '@aws-sdk/client-s3';
import { Readable } from 'node:stream';
import { S3Driver } from './s3.driver';
import { StorageObjectChangedError } from '../interfaces/storage-driver.interface';

function createDriver(): S3Driver {
  return new S3Driver({
    endpoint: 'http://127.0.0.1:9000',
    bucket: 'bucket',
    region: 'us-east-1',
    credentials: {
      accessKeyId: 'test',
      secretAccessKey: 'test',
    },
  });
}

describe('S3Driver', () => {
  it('uses conditional bounded reads and rechecks the current object identity', async () => {
    const driver = createDriver();
    const head = { ETag: 'etag-1', ContentLength: 10, VersionId: 'version-1' };
    const send = jest.fn(async (command: any) =>
      command instanceof HeadObjectCommand
        ? head
        : { Body: Readable.from([Buffer.from('3456')]) },
    );
    (driver.getDriver() as any).send = send;
    const part = await driver.readVersionedRange('attachment.bin', 3, 4);
    expect(part.data).toEqual(Buffer.from('3456'));
    expect(send.mock.calls[1][0].input).toMatchObject({
      Range: 'bytes=3-6',
      IfMatch: 'etag-1',
      VersionId: 'version-1',
    });
    head.ETag = 'etag-2';
    await expect(
      driver.readVersionedRange('attachment.bin', 3, 4, part.version),
    ).rejects.toThrow(StorageObjectChangedError);
    driver.getDriver().destroy();
  });

  it('discards bytes when the object changes during a range read', async () => {
    const driver = createDriver();
    let reads = 0;
    (driver.getDriver() as any).send = jest.fn(async (command: any) =>
      command instanceof HeadObjectCommand
        ? { ETag: ++reads === 1 ? 'before' : 'after', ContentLength: 4 }
        : { Body: Readable.from([Buffer.from('data')]) },
    );
    await expect(
      driver.readVersionedRange('attachment.bin', 0, 4),
    ).rejects.toThrow(StorageObjectChangedError);
    driver.getDriver().destroy();
  });

  it('rejects a storage backend that ignores the requested range limit', async () => {
    const driver = createDriver();
    (driver.getDriver() as any).send = jest.fn(async (command: any) =>
      command instanceof HeadObjectCommand
        ? { ETag: 'etag', ContentLength: 40000 }
        : { Body: Readable.from([Buffer.alloc(40000)]) },
    );
    await expect(
      driver.readVersionedRange('attachment.bin', 0, 16384),
    ).rejects.toThrow(/exceeds its limit/);
    driver.getDriver().destroy();
  });
  it('passes the abort signal to S3 while acquiring a read stream', async () => {
    const driver = createDriver();
    const controller = new AbortController();
    const send = jest.fn().mockImplementation(
      (_command, options: { abortSignal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          options.abortSignal.addEventListener(
            'abort',
            () => reject(options.abortSignal.reason),
            { once: true },
          );
        }),
    );
    (driver.getDriver() as any).send = send;

    const reading = driver.readStream('attachment.bin', controller.signal);
    controller.abort(new DOMException('Stopped', 'AbortError'));

    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
    expect(send).toHaveBeenCalledWith(expect.any(Object), {
      abortSignal: controller.signal,
    });
    driver.getDriver().destroy();
  });

  it.each([
    new NoSuchKey({
      message: 'missing',
      $metadata: { httpStatusCode: 404 },
    }),
    new NotFound({
      message: 'missing',
      $metadata: { httpStatusCode: 404 },
    }),
    { name: 'NotFound' },
    { $metadata: { httpStatusCode: 404 } },
  ])('treats an S3 missing-object response as absent', async (error) => {
    const driver = createDriver();
    (driver.getDriver() as any).send = jest.fn().mockRejectedValue(error);

    await expect(driver.exists('missing.bin')).resolves.toBe(false);
    driver.getDriver().destroy();
  });

  it.each([
    { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } },
    new Error('network unavailable'),
  ])('keeps non-404 S3 failures fail-closed', async (error) => {
    const driver = createDriver();
    (driver.getDriver() as any).send = jest.fn().mockRejectedValue(error);

    await expect(driver.exists('unknown.bin')).rejects.toBe(error);
    driver.getDriver().destroy();
  });

  it('rejects a missing copy source without a separate existence check', async () => {
    const driver = createDriver();
    const send = jest.fn().mockRejectedValue(
      new NoSuchKey({ message: 'missing', $metadata: { httpStatusCode: 404 } }),
    );
    (driver.getDriver() as any).send = send;
    try {
      await expect(driver.copy('missing.bin', 'copy.bin')).rejects.toThrow(
        /Failed to copy/,
      );
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(expect.any(CopyObjectCommand));
    } finally {
      driver.getDriver().destroy();
    }
  });

  it('serializes a Unicode CopySource without changing the destination key', async () => {
    const requests: any[] = [];
    const requestHandler = {
      handle: jest.fn(async (request: any) => {
        requests.push(request);
        const isCopy = request.method === 'PUT';
        return {
          response: {
            statusCode: 200,
            headers: isCopy ? { 'content-type': 'application/xml' } : {},
            body: isCopy
              ? Readable.from([
                  '<CopyObjectResult><ETag>"etag"</ETag><LastModified>2026-08-22T00:00:00.000Z</LastModified></CopyObjectResult>',
                ])
              : undefined,
          },
        };
      }),
    };
    const driver = new S3Driver({
      endpoint: 'http://127.0.0.1:9000',
      bucket: 'source-bucket',
      region: 'us-east-1',
      forcePathStyle: true,
      credentials: {
        accessKeyId: 'test',
        secretAccessKey: 'test',
      },
      requestHandler,
    });
    const sourceKey = 'workspace/files/source id/Заметка 100%/../report #1.pdf';
    const destinationKey = 'workspace/files/destination id/Копия отчёта #1.pdf';

    await driver.copy(sourceKey, destinationKey);

    const copyRequest = requests.find((request) => request.method === 'PUT');
    expect(copyRequest.headers['x-amz-copy-source']).toBe(
      'source-bucket/workspace/files/source%20id/%D0%97%D0%B0%D0%BC%D0%B5%D1%82%D0%BA%D0%B0%20100%25/%2E%2E/report%20%231.pdf',
    );
    expect(copyRequest.path).toBe(
      '/source-bucket/workspace/files/destination%20id/%D0%9A%D0%BE%D0%BF%D0%B8%D1%8F%20%D0%BE%D1%82%D1%87%D1%91%D1%82%D0%B0%20%231.pdf',
    );
    driver.getDriver().destroy();
  });
});
