import { int, lit, obj, opt, str, union } from '@earendil-works/pi-schema'

const bounds = { start_at: opt(str()), end_at: opt(str()) }
export const scheduleParameter = union([
  obj(
    {
      kind: lit('once'),
      run_at: opt(
        str({
          description:
            'For a clock time such as 9 a.m.: RFC 3339 with the offset of the user, e.g. 2027-01-05T09:00:00+09:00. A weekday means its nearest coming date after now, tomorrow included, whatever other reservations were made: take the date from the next days you were given.',
        }),
      ),
      delay_seconds: opt(
        int({
          minimum: 60,
          maximum: 31536000,
          description: 'Only when the user asks for a delay such as in 30 minutes.',
        }),
      ),
    },
    { open: true },
  ),
  obj(
    {
      kind: lit('interval'),
      every_seconds: int({ minimum: 60, maximum: 31536000 }),
      ...bounds,
    },
    { open: true },
  ),
  obj(
    {
      kind: lit('cron'),
      expression: str({
        maxLength: 256,
        description:
          'Five numeric fields: minute hour day-of-month month day-of-week. Day-of-month L is the last day of the month (0 17 L * *). Day-of-week 2#1 is the first Tuesday of the month and 5L the last Friday. Day-of-month or day-of-week must be *.',
      }),
      timezone: str({ maxLength: 100 }),
      days_off: opt(
        union([lit('skip_holidays'), lit('previous_workday'), lit('next_workday')], {
          description:
            'Only when the owner says so. skip_holidays: no run on national holidays of Japan (祝日は除いて); weekends follow expression. previous_workday or next_workday: a run on a weekend or such a holiday moves to the workday before or after it, so the last workday of each month is 0 17 L * * with previous_workday, and 毎月25日、休みなら前の営業日 is 0 9 25 * * with it.',
        }),
      ),
      ...bounds,
    },
    { open: true },
  ),
])
