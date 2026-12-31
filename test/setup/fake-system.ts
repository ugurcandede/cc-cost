import type { Exec, System } from '../../src/setup/schedule.ts';
import { tempDir } from '../tmp.ts';

// A fake of each platform's scheduler. Windows keeps the task's action arguments the way PowerShell would
// store them from the registration script; `fail` names commands (or a word of the PowerShell script) that fail.
export function fakeSystem(platform: NodeJS.Platform, opts: { fail?: string[]; env?: System['env']; home?: string } = {}) {
    const home = opts.home ?? tempDir('cc-cost-home-');
    const calls: string[][] = [];
    let task: string | undefined;
    const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
    const exec: Exec = (cmd, args) => {
        calls.push([cmd, ...args]);
        const script = cmd === 'powershell.exe' ? Buffer.from(args.at(-1)!, 'base64').toString('utf16le') : '';
        const failed = opts.fail?.find((f) => [cmd, ...args].join(' ').includes(f) || script.includes(f));
        if (failed) return { status: 1, stdout: '', stderr: `${failed} failed\n` };
        if (script.includes('Register-ScheduledTask')) task = script.match(/-Argument '((?:[^']|'')*)'/)![1]!.replace(/''/g, "'");
        if (script.includes('Get-ScheduledTask')) return task === undefined ? { status: 1, stdout: '', stderr: 'no task' } : ok(Buffer.from(task).toString('base64') + '\r\n');
        if (cmd === 'schtasks' && args[0] === '/Query') return task === undefined ? { status: 1, stdout: '', stderr: 'not found' } : ok();
        if (cmd === 'schtasks' && args[0] === '/Delete') task = undefined;
        return ok();
    };
    const sys: System = { platform, home, env: opts.env ?? { CC_COST_TASK: 'cc-cost-test' }, uid: 501, exec };
    return { sys, calls, setTask: (args: string) => (task = args) };
}
