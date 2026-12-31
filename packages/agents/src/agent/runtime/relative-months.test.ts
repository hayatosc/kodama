import type { Message } from '@earendil-works/pi-ai'
import { expect, it } from 'vite-plus/test'
import { withMonths } from './relative-months.ts'

const now = Date.parse('2026-12-31T16:30:00Z')
const said = (content: string): Message => ({ role: 'user', content, timestamp: now })

it('says which month is meant beside the latest message, in the zone of the user', () => {
  const messages = [said('来月の予定は？'), said('来月の勤務表を作って')]
  const [earlier, latest] = withMonths(messages, now, 'Asia/Tokyo')
  expect(earlier).toEqual(messages[0])
  expect(latest?.content).toMatch(/^来月の勤務表を作って\n\n\[Host note: .*\(来月\) is 2027-02/u)
  expect(withMonths(messages, now, 'UTC')[1]?.content).toContain('(来月) is 2027-01')
})

it('leaves other messages as they are', () => {
  const messages = [said('来月の予定は？'), said('1月の勤務表を作って')]
  expect(withMonths(messages, now, 'Asia/Tokyo')).toBe(messages)
})
