// Run by test/setup/prompt.test.ts with test/fake-tty.mjs preloaded: one menu and one question on the
// process's own streams.
import { painter } from '../../src/cli/format.ts';
import { Cancelled, input, select } from '../../src/setup/prompt.ts';

const t = { input: process.stdin, output: process.stdout, paint: painter(false) };
try {
    const c = await select(t, ['Pick'], 'keys', [{ label: 'One', value: 1 }, { label: 'Two', value: 2 }]);
    const name = await input(t, 'Name?');
    process.stdout.write(`picked ${c.value}, named ${name}\n`);
} catch (e) {
    if (!(e instanceof Cancelled)) throw e;
    process.stdout.write('cancelled\n');
}
