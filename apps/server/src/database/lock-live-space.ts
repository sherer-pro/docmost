import { NotFoundException } from '@nestjs/common';
import { KyselyTransaction } from './types/kysely.types';

export async function lockLiveSpace(
  trx: KyselyTransaction,
  workspaceId: string,
  spaceId: string,
): Promise<void> {
  const space = await trx
    .selectFrom('spaces')
    .select('id')
    .where('id', '=', spaceId)
    .where('workspaceId', '=', workspaceId)
    .where('deletedAt', 'is', null)
    .forShare()
    .executeTakeFirst();
  if (!space) throw new NotFoundException('Space not found');
}
