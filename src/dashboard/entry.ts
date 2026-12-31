// The page bundle's entry (scripts/build.mjs). Left out of the coverage gate and of test/core/all-files.test.ts:
// importing it starts the page on the real window, which tests never have; they call start() with their own.
import { start } from './main.ts';

start(window);
