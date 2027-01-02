interface CronFields {
  readonly minutes: ReadonlySet<number>;
  readonly hours: ReadonlySet<number>;
  readonly daysOfMonth: ReadonlySet<number>;
  readonly months: ReadonlySet<number>;
  readonly daysOfWeek: ReadonlySet<number>;
  readonly domWildcard: boolean;
  readonly dowWildcard: boolean;
}

const MONTH_ALIASES: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const DOW_ALIASES: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

function parseTokenValue(raw: string, aliases?: Record<string, number>): number {
  const lower = raw.toLowerCase();
  if (aliases && lower in aliases) return aliases[lower]!;
  if (!/^\d+$/.test(lower)) throw new Error(`Invalid cron token: ${raw}`);
  return Number(lower);
}

function parseField(
  expr: string,
  min: number,
  max: number,
  aliases?: Record<string, number>,
  normalizeSunday = false,
): { readonly values: Set<number>; readonly isWildcard: boolean } {
  const values = new Set<number>();
  const trimmed = expr.trim();
  const isWildcard = trimmed === "*";

  for (const part of trimmed.split(",")) {
    const [rangePart, stepPart] = part.split("/");
    if (!rangePart || part.split("/").length > 2) {
      throw new Error(`Invalid cron field segment: ${part}`);
    }
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`Invalid cron step: ${part}`);
    }

    let start: number;
    let end: number;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const [a, b] = rangePart.split("-");
      if (!a || !b || rangePart.split("-").length > 2) {
        throw new Error(`Invalid cron range: ${part}`);
      }
      start = parseTokenValue(a, aliases);
      end = parseTokenValue(b, aliases);
    } else {
      start = parseTokenValue(rangePart, aliases);
      end = stepPart === undefined ? start : max;
    }

    if (start < min || end > max || start > end) {
      throw new Error(`Cron value out of range [${min}..${max}]: ${part}`);
    }

    for (let v = start; v <= end; v += step) {
      values.add(normalizeSunday && v === 7 ? 0 : v);
    }
  }

  if (values.size === 0) throw new Error(`Empty cron field: ${expr}`);
  return { values, isWildcard };
}

export function parseCronExpression(expression: string): CronFields {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new Error(`Expected 5-field cron expression, got ${parts.length}: ${expression}`);
  }
  const min = parseField(parts[0]!, 0, 59);
  const hour = parseField(parts[1]!, 0, 23);
  const dom = parseField(parts[2]!, 1, 31);
  const month = parseField(parts[3]!, 1, 12, MONTH_ALIASES);
  const dow = parseField(parts[4]!, 0, 7, DOW_ALIASES, true);
  return {
    minutes: min.values,
    hours: hour.values,
    daysOfMonth: dom.values,
    months: month.values,
    daysOfWeek: dow.values,
    domWildcard: dom.isWildcard,
    dowWildcard: dow.isWildcard,
  };
}

interface ZonedParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly dayOfWeek: number;
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timezone?: string): Intl.DateTimeFormat {
  const key = timezone ?? "__local__";
  let fmt = formatterCache.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      weekday: "short",
      hourCycle: "h23",
    });
    formatterCache.set(key, fmt);
  }
  return fmt;
}

function getZonedParts(ms: number, fmt: Intl.DateTimeFormat): ZonedParts {
  const parts = fmt.formatToParts(new Date(ms));
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let dayOfWeek = 0;
  for (const p of parts) {
    if (p.type === "year") year = Number(p.value);
    else if (p.type === "month") month = Number(p.value);
    else if (p.type === "day") day = Number(p.value);
    else if (p.type === "hour") hour = Number(p.value) % 24;
    else if (p.type === "minute") minute = Number(p.value);
    else if (p.type === "weekday") dayOfWeek = WEEKDAY_MAP[p.value] ?? 0;
  }
  return { year, month, day, hour, minute, dayOfWeek };
}

function matchesCron(fields: CronFields, z: ZonedParts): boolean {
  if (!fields.months.has(z.month)) return false;
  if (!fields.hours.has(z.hour)) return false;
  if (!fields.minutes.has(z.minute)) return false;
  const domMatch = fields.daysOfMonth.has(z.day);
  const dowMatch = fields.daysOfWeek.has(z.dayOfWeek);
  if (fields.domWildcard && fields.dowWildcard) return true;
  if (fields.domWildcard) return dowMatch;
  if (fields.dowWildcard) return domMatch;
  return domMatch || dowMatch;
}

export function nextCronAt(expression: string, afterMs: number, timezone?: string): number {
  const fields = parseCronExpression(expression);
  const fmt = getFormatter(timezone);
  // Advance to the start of the next whole minute.
  let cursor = Math.floor(afterMs / 60_000) * 60_000 + 60_000;
  const limit = cursor + 366 * 24 * 60 * 60_000;

  while (cursor <= limit) {
    const z = getZonedParts(cursor, fmt);
    if (!fields.months.has(z.month) || (!fields.domWildcard && !fields.dowWildcard ? !fields.daysOfMonth.has(z.day) && !fields.daysOfWeek.has(z.dayOfWeek) : fields.domWildcard ? !fields.daysOfWeek.has(z.dayOfWeek) : !fields.daysOfMonth.has(z.day))) {
      cursor += 60 * 60_000;
      continue;
    }
    if (!fields.hours.has(z.hour)) {
      cursor += (60 - z.minute) * 60_000;
      continue;
    }
    if (matchesCron(fields, z)) return cursor;
    cursor += 60_000;
  }

  throw new Error(`No matching occurrence within 366 days for cron: ${expression}`);
}
