import pino from 'pino';
import { env } from '../config/env.ts';
export const log = pino({ level: process.env.VITEST ? 'silent' : env.logLevel, base: undefined, timestamp: pino.stdTimeFunctions.isoTime });
