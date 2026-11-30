import { DB } from '@docmost/db/types/db';
import { PageEmbeddings } from '@docmost/db/types/embeddings.types';
import { ShareAccessPolicy } from './share-access.types';

export interface DbInterface extends DB {
  pageEmbeddings: PageEmbeddings;
  shareAccessPolicies: ShareAccessPolicy;
}
