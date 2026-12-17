import { PassThrough, Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { setImmediate } from 'node:timers/promises';
import { createByteCountingStream } from './utils';

describe('createByteCountingStream', () => {
  it('passes through every byte when the consumer starts late', async () => {
    const source = Readable.from([Buffer.from('abc'), Buffer.from('de')]);
    const { stream, getBytesRead } = createByteCountingStream(source);
    await setImmediate();
    await expect(buffer(stream)).resolves.toEqual(Buffer.from('abcde'));
    expect(getBytesRead()).toBe(5);
  });

  it('reports a premature close even before the driver starts reading', async () => {
    const source = new PassThrough();
    const { stream } = createByteCountingStream(source);
    source.write('partial');
    source.destroy();
    await setImmediate();
    expect(stream.destroyed).toBe(true);
    await expect(buffer(stream)).rejects.toMatchObject({
      code: 'ERR_STREAM_PREMATURE_CLOSE',
    });
  });
});
