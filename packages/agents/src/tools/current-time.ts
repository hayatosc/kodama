import { obj } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'

export const currentTimeTool = defineTool({
  name: 'current_time',
  description: 'Read the current UTC time in ISO 8601 format.',
  parameters: obj({}, { open: true }),
  replay: 'safe',
  execute: async () => ({ output: [{ type: 'text', text: new Date().toISOString() }] }),
})
