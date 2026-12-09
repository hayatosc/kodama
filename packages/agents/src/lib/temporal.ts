/**
 * Types for the native Temporal global.
 *
 * Workers expose it when the `temporal` compatibility flag is set, and by
 * default from compatibility date 2026-12-01. The agent Worker stays on
 * 2026-10-01 and sets the flag. Node 24 does not provide this global.
 *
 * @module
 */

interface TemporalDurationLike {
  days?: number
  hours?: number
  minutes?: number
  seconds?: number
  milliseconds?: number
  microseconds?: number
  nanoseconds?: number
}

declare global {
  namespace Temporal {
    interface Instant {
      epochMilliseconds: number
      toZonedDateTimeISO(timeZone: string): ZonedDateTime
    }
    interface ZonedDateTime {
      epochMilliseconds: number
      toPlainDate(): PlainDate
      toPlainDateTime(): PlainDateTime
    }
    interface PlainDate {
      month: number
      day: number
      dayOfWeek: number
      add(duration: TemporalDurationLike): PlainDate
      toPlainDateTime(time: { hour: number; minute: number }): PlainDateTime
    }
    interface PlainDateTime {
      minute: number
      hour: number
      day: number
      month: number
      dayOfWeek: number
      with(fields: {
        second?: number
        millisecond?: number
        microsecond?: number
        nanosecond?: number
      }): PlainDateTime
      add(duration: TemporalDurationLike): PlainDateTime
      toZonedDateTime(
        timeZone: string,
        options?: { disambiguation?: 'compatible' | 'earlier' | 'later' | 'reject' },
      ): ZonedDateTime
      equals(other: PlainDateTime): boolean
    }
    namespace Instant {
      function from(iso: string): Instant
      function fromEpochMilliseconds(epochMilliseconds: number): Instant
    }
    namespace PlainDate {
      function compare(one: PlainDate, two: PlainDate): number
    }
    namespace PlainDateTime {
      function compare(one: PlainDateTime, two: PlainDateTime): number
    }
  }
}

export {}
