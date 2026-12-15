/**
 * Date helpers for records whose `date` field was historically written with
 * `toLocaleDateString()`. That output is locale-dependent ("12/25/2026" in
 * en-US, "25/12/2026" in fr-FR), and `new Date("25/12/2026")` is Invalid —
 * or worse, "05/12/2026" silently parses as May 12 instead of 5 December.
 *
 * New records carry a numeric `createdAt` (epoch ms); these helpers prefer
 * it and fall back to a best-effort parse of the legacy string.
 */

/** True when this browser's short date format puts the day before the month. */
function localeIsDayFirst(): boolean {
    const sample = new Date(2000, 11, 25).toLocaleDateString();
    const dayIdx = sample.indexOf('25');
    const monthIdx = sample.indexOf('12');
    return dayIdx !== -1 && monthIdx !== -1 && dayIdx < monthIdx;
}

function validDate(d: Date): Date | null {
    return isNaN(d.getTime()) ? null : d;
}

/** Parse an epoch number, ISO string, or locale short date. Returns null if unparseable. */
export function parseStoredDate(value: unknown): Date | null {
    if (typeof value === 'number') return validDate(new Date(value));
    if (typeof value !== 'string' || !value.trim()) return null;
    const str = value.trim();

    // ISO date-only → local midnight (new Date('YYYY-MM-DD') would be UTC).
    const isoDay = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
    if (isoDay) {
        return validDate(new Date(Number(isoDay[1]), Number(isoDay[2]) - 1, Number(isoDay[3])));
    }
    if (/^\d{4}-\d{2}-\d{2}T/.test(str)) return validDate(new Date(str));

    // Locale short date: a/b/yyyy, a.b.yyyy or a-b-yyyy.
    const short = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(str);
    if (short) {
        const a = Number(short[1]);
        const b = Number(short[2]);
        const year = Number(short[3]);
        let day: number;
        let month: number;
        if (a > 12) { day = a; month = b; }
        else if (b > 12) { month = a; day = b; }
        else if (localeIsDayFirst()) { day = a; month = b; }
        else { month = a; day = b; }
        if (month < 1 || month > 12 || day < 1 || day > 31) return null;
        return validDate(new Date(year, month - 1, day));
    }

    return validDate(new Date(str));
}

/** Epoch ms for a record: `createdAt` when present, else the parsed legacy `date`. 0 if unknown. */
export function recordTime(record: { createdAt?: number }, legacyDate: unknown): number {
    if (typeof record.createdAt === 'number' && Number.isFinite(record.createdAt)) {
        return record.createdAt;
    }
    return parseStoredDate(legacyDate)?.getTime() ?? 0;
}

/** Lowercase + trim an email so it matches the Firebase Auth token's email. */
export function normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
}
