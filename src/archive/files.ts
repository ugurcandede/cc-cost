// The archive's files. Where each lives and how it is read are in src/core/files.ts, which the page shares.

import { validMachine } from '../core/files.ts';

export {
    ArchiveError, INDEX, OVERRIDES, asHeader, asMonth, asWhole, copyOf, decode, encode, headerPath, monthPath, oldHeaderPath, oldMonthPath,
    pricesPath, validMachine, type Index,
} from '../core/files.ts';

export const OLD_PRICING = 'pricing.json';

export function hostMachine(hostname: string): string {
    const name = hostname.replace(/[^A-Za-z0-9._-]/g, '_');
    return validMachine(name) ? name : 'machine';
}
