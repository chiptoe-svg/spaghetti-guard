import { readFileSync } from 'node:fs';
import type { Mock } from 'vitest';
import data from '@/data/x.json';
import { d } from '@/lib/domain/d';
export const ok = [readFileSync, data, d];
export type M = Mock;
