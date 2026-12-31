// Where the archive's files are kept: a folder (synced or local) or a folder on an SSH server.
// Paths are relative and POSIX (see paths.ts); text is UTF-8.

// own: this machine's name; backup: only the backup folder, which the others leave out (see isBackup)
export type Selection = 'all' | { own: string } | 'backup';

export interface Store {
    read(selection: Selection): Promise<Map<string, string>>; // relative path -> UTF-8 text
    // Each file replaced atomically, the files appearing in the map's order: a file put after the ones it lists
    // (months, then header, then index) is never seen naming one that is not there yet
    write(files: Map<string, string>): Promise<void>;
    remove(paths: string[]): Promise<void>;                     // missing paths are ignored
    readonly where: string;                                     // for messages: a folder path or user@host:path
}
