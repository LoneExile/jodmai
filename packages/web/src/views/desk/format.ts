const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short' });
const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const dated = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const day = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });

const DAY = 86_400_000;
const startOfDay = (value: Date) => new Date(value).setHours(0, 0, 0, 0);
const daysAgo = (value: Date) => Math.round((startOfDay(new Date()) - startOfDay(value)) / DAY);

/** For a list: the time today, the day this week, else the date. */
export function shortTime(at: string): string {
  const value = new Date(at);
  const ago = daysAgo(value);
  if (ago === 0) return time.format(value);
  if (ago === 1) return 'Yesterday';
  if (ago > 1 && ago < 7) return weekday.format(value);
  return (value.getFullYear() === new Date().getFullYear() ? date : dated).format(value);
}

/** Above a message: day and time. */
export function fullTime(at: string): string {
  const value = new Date(at);
  if (daysAgo(value) === 0) return `Today, ${time.format(value)}`;
  const sameYear = value.getFullYear() === new Date().getFullYear();
  return `${(sameYear ? day : dated).format(value)}, ${time.format(value)}`;
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export const hasThai = (text: string) => /[\u0E00-\u0E7F]/.test(text);

export const clock = (at: string) => time.format(new Date(at));

const longDay = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});

/** Between the mails of one day and the next. */
export function dayLabel(at: string): string {
  const value = new Date(at);
  const ago = daysAgo(value);
  if (ago === 0) return 'Today';
  if (ago === 1) return 'Yesterday';
  const sameYear = value.getFullYear() === new Date().getFullYear();
  return (sameYear ? longDay : dated).format(value);
}
