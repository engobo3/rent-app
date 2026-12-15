import { describe, it, expect, vi, afterEach } from 'vitest';
import { parseStoredDate, recordTime, normalizeEmail } from './dateUtils';

describe('parseStoredDate', () => {
    afterEach(() => vi.restoreAllMocks());

    it('parses epoch numbers and ISO strings', () => {
        expect(parseStoredDate(1707000000000)?.getTime()).toBe(1707000000000);
        expect(parseStoredDate('2026-12-25T10:00:00.000Z')?.toISOString()).toBe('2026-12-25T10:00:00.000Z');
        const day = parseStoredDate('2026-12-25');
        expect([day?.getFullYear(), day?.getMonth(), day?.getDate()]).toEqual([2026, 11, 25]);
    });

    it('parses unambiguous day-first dates that new Date() rejects', () => {
        const d = parseStoredDate('25/12/2026');
        expect([d?.getFullYear(), d?.getMonth(), d?.getDate()]).toEqual([2026, 11, 25]);
        const dotted = parseStoredDate('25.12.2026');
        expect([dotted?.getMonth(), dotted?.getDate()]).toEqual([11, 25]);
    });

    it('parses unambiguous month-first dates', () => {
        const d = parseStoredDate('12/25/2026');
        expect([d?.getMonth(), d?.getDate()]).toEqual([11, 25]);
    });

    it('resolves ambiguous dates using the browser locale order', () => {
        vi.spyOn(Date.prototype, 'toLocaleDateString').mockReturnValue('25/12/2000');
        const fr = parseStoredDate('05/12/2026');
        expect([fr?.getMonth(), fr?.getDate()]).toEqual([11, 5]);

        vi.spyOn(Date.prototype, 'toLocaleDateString').mockReturnValue('12/25/2000');
        const us = parseStoredDate('05/12/2026');
        expect([us?.getMonth(), us?.getDate()]).toEqual([4, 12]);
    });

    it('returns null for garbage', () => {
        expect(parseStoredDate('not a date')).toBeNull();
        expect(parseStoredDate('')).toBeNull();
        expect(parseStoredDate(undefined)).toBeNull();
        expect(parseStoredDate('40/40/2026')).toBeNull();
    });
});

describe('recordTime', () => {
    it('prefers createdAt over the legacy string', () => {
        expect(recordTime({ createdAt: 123 }, '25/12/2026')).toBe(123);
    });
    it('falls back to the legacy string, and to 0 when unparseable', () => {
        expect(recordTime({}, '2026-12-25')).toBe(new Date(2026, 11, 25).getTime());
        expect(recordTime({}, 'nope')).toBe(0);
    });
});

describe('normalizeEmail', () => {
    it('trims and lowercases', () => {
        expect(normalizeEmail('  Jean.Dupont@Example.COM ')).toBe('jean.dupont@example.com');
    });
});
