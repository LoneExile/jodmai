import { s3Client, s3ObjectStore } from '@jodmai/providers/object-store';
import type { Storage } from '../config.ts';
import { fsBlobStore } from './fs.ts';
import type { BlobStore } from './index.ts';
import { objectBlobStore } from './s3.ts';

/** Where the configuration says raw messages are kept. */
export const openBlobStore = (storage: Storage): BlobStore =>
  storage.kind === 'fs'
    ? fsBlobStore(storage.dataDir)
    : objectBlobStore(s3ObjectStore(s3Client(storage), storage.bucket), '');
