import Gettext from 'gettext';
import GLib from 'gi://GLib';

// A reminder is stale once its event started longer ago than this.
const STALE_AFTER_MS = 60 * 1000;

// GNOME's event reminders come from evolution-data-server. Their body is
// "<summary>\n<date> (<duration>) <location>", where the date is printed with
// one of these formats, translated in evolution-data-server's own domain.
const EVOLUTION_DOMAIN = 'evolution-data-server';
const EVOLUTION_FORMATS = ['%a %m/%d/%Y %I:%M %p', '%a %m/%d/%Y %H:%M'];

// "2:30 PM", "14:30", "02:30pm"
const TIME_PATTERN = /(?<hour>\d{1,2}):(?<minute>\d{2})\s*(?:(?<pm>PM)|(?<am>AM))?/i;

// The start of any numeric date: "12/24/", "24.12.", "2026-12-"
const DATE_PATTERN = /\d[./-]\d{1,2}[./-]/;

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const meridiem = hour =>
  escapeRegExp(GLib.DateTime.new_local(2000, 1, 1, hour, 0, 0).format('%p'));

const fieldPattern = field => {
  switch (field) {
    case 'Y': return '(?<year>\\d{4})';
    case 'm': return '(?<month>\\d{1,2})';
    case 'd': return '\\s*(?<day>\\d{1,2})';
    case 'H':
    case 'k':
    case 'I':
    case 'l': return '\\s*(?<hour>\\d{1,2})';
    case 'M': return '(?<minute>\\d{2})';
    case 'p': return `(?:(?<pm>${meridiem(13)})|(?<am>${meridiem(1)}))`;
    default: return '.+?';
  }
};

// Builds a regex that reads back what strftime() wrote with this format.
const strftimeRegExp = format => {
  const source = format
    .split(/%[-_0^#EO]*([a-zA-Z])/)
    .map((part, index) => (index % 2 ? fieldPattern(part) : escapeRegExp(part)))
    .join('');
  return new RegExp(`^${source}`, 'im');
};

const to24Hour = ({ hour, am, pm }) => {
  if (pm !== undefined) {
    return Number(hour) % 12 + 12;
  }
  return am !== undefined ? Number(hour) % 12 : Number(hour);
};

// Returns when the event starts, or null if the text doesn't say.
export const parseEventTime = (body, now = new Date()) => {
  for (const format of EVOLUTION_FORMATS) {
    const date = body.match(strftimeRegExp(Gettext.dgettext(EVOLUTION_DOMAIN, format)))?.groups;
    if (date?.year) {
      return new Date(date.year, date.month - 1, date.day, to24Hour(date), date.minute);
    }
  }

  // A lone time means today. Next to a date we can't read it could be any day,
  // and guessing would throw away reminders for upcoming events.
  const time = DATE_PATTERN.test(body) ? null : body.match(TIME_PATTERN)?.groups;
  if (!time || to24Hour(time) > 23 || time.minute > 59) {
    return null;
  }
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), to24Hour(time), time.minute);
};

const isEventReminder = ({ title, body, source }) => {
  const contains = (text, word) => (text ?? '').toLowerCase().includes(word);
  return contains(source?.title, 'calendar') ||
    contains(title, 'reminder') ||
    contains(title, 'event') ||
    contains(body, 'reminder');
};

export const isStaleReminder = notification => {
  if (!isEventReminder(notification)) {
    return false;
  }
  const eventTime = parseEventTime(notification.body ?? '');
  return eventTime !== null && Date.now() - eventTime.getTime() > STALE_AFTER_MS;
};
