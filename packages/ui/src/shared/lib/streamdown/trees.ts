import { visit } from 'unist-util-visit'
import { parseMarkdownIntoBlocks } from './blocks.js'
import { htmlIds, markdownToHast } from './processor.js'
import type { Root } from 'hast'

export function markdownTrees(markdown: string, scope: string): Root[] {
  const ids = htmlIds(markdown)
  return parseMarkdownIntoBlocks(markdown).map((block) => {
    const tree = markdownToHast(block, ids, scope)
    visit(tree, (node) => {
      delete node.position
    })
    return tree
  })
}
