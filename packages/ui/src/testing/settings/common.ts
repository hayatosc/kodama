import { now } from '../workspace.js'

const H = 3_600_000
const DAY = 24 * H

export const at = (ago: number) => now.getTime() - ago
export { DAY, H }
