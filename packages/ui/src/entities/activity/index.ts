/**
 * The activity entity: what an agent did while nobody was watching, as a timeline.
 *
 * @see design/components/ActivityFeed
 * @module
 */

/** The timeline of events, newest first, with a compact form for the right pane. */
export { default as ActivityFeed } from './ui/ActivityFeed.svelte'
/** One event, where it came from, how a notification becomes one, and how the feed writes its time. */
export {
  ACTIVITY_SOURCE_WORDS,
  activityOf,
  formatActivityTime,
  type ActivityItem,
  type ActivitySource,
} from './model/activity.js'
