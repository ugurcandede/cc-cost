// The data cc-cost 2.0 left behind, written by its own writer (test/v2/), before any 3.0 runs:
//   node seed.mjs <data folder> <machine>=<Claude folder> ...
// Each machine's transcripts (made by the runner) are synced the way 2.0 synced them, in UTC.
import { sync } from '../../test/v2/sync.ts';

const [dir, ...machines] = process.argv.slice(2);
for (const m of machines) {
    const [machine, claude] = m.split('=');
    await sync({ syncDir: dir, machine, lang: 'en', timezone: 'UTC', anonymize: false, claudeDirs: [claude] });
    console.log(`2.0: ${machine} into ${dir}`);
}
