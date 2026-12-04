import { fileURLToPath } from 'node:url';

export const program = fileURLToPath(new URL('../tools/station.mjs', import.meta.url));
export const drill = fileURLToPath(new URL('../tools/drill.mjs', import.meta.url));
