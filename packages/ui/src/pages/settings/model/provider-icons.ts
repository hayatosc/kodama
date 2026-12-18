import anthropic from '@lobehub/icons-static-svg/icons/anthropic.svg'
import azureColor from '@lobehub/icons-static-svg/icons/azure-color.svg'
import baseten from '@lobehub/icons-static-svg/icons/baseten.svg'
import bedrockColor from '@lobehub/icons-static-svg/icons/bedrock-color.svg'
import cerebras from '@lobehub/icons-static-svg/icons/cerebras.svg'
import cloudflareColor from '@lobehub/icons-static-svg/icons/cloudflare-color.svg'
import deepseekColor from '@lobehub/icons-static-svg/icons/deepseek-color.svg'
import figmaColor from '@lobehub/icons-static-svg/icons/figma-color.svg'
import fireworksColor from '@lobehub/icons-static-svg/icons/fireworks-color.svg'
import geminiColor from '@lobehub/icons-static-svg/icons/gemini-color.svg'
import github from '@lobehub/icons-static-svg/icons/github.svg'
import githubCopilot from '@lobehub/icons-static-svg/icons/githubcopilot.svg'
import googleColor from '@lobehub/icons-static-svg/icons/google-color.svg'
import groq from '@lobehub/icons-static-svg/icons/groq.svg'
import huggingfaceColor from '@lobehub/icons-static-svg/icons/huggingface-color.svg'
import kimi from '@lobehub/icons-static-svg/icons/kimi.svg'
import lingColor from '@lobehub/icons-static-svg/icons/ling-color.svg'
import metaColor from '@lobehub/icons-static-svg/icons/meta-color.svg'
import minimaxColor from '@lobehub/icons-static-svg/icons/minimax-color.svg'
import mistralColor from '@lobehub/icons-static-svg/icons/mistral-color.svg'
import moonshot from '@lobehub/icons-static-svg/icons/moonshot.svg'
import notion from '@lobehub/icons-static-svg/icons/notion.svg'
import nvidiaColor from '@lobehub/icons-static-svg/icons/nvidia-color.svg'
import openai from '@lobehub/icons-static-svg/icons/openai.svg'
import opencode from '@lobehub/icons-static-svg/icons/opencode.svg'
import openrouter from '@lobehub/icons-static-svg/icons/openrouter.svg'
import qwenColor from '@lobehub/icons-static-svg/icons/qwen-color.svg'
import togetherColor from '@lobehub/icons-static-svg/icons/together-color.svg'
import vercel from '@lobehub/icons-static-svg/icons/vercel.svg'
import vertexaiColor from '@lobehub/icons-static-svg/icons/vertexai-color.svg'
import xai from '@lobehub/icons-static-svg/icons/xai.svg'
import xiaomiMimo from '@lobehub/icons-static-svg/icons/xiaomimimo.svg'
import zai from '@lobehub/icons-static-svg/icons/zai.svg'
import atlassian from '../assets/atlassian.svg'
import linear from '../assets/linear.svg'
import sentry from '../assets/sentry.svg'
import stripe from '../assets/stripe.svg'
import supabaseColor from '../assets/supabase.svg'

export interface ProviderIconAsset {
  readonly src: string
  /**
   * `color` renders as a normal `<img>` to preserve brand fills/gradients.
   * `mask` renders through CSS `mask-image` + `bg-current` because monochrome SVGs use
   * `currentColor`, which does not inherit CSS color inside `<img>` in dark mode.
   */
  readonly kind: 'color' | 'mask'
}

const color = (src: string): ProviderIconAsset => ({ src, kind: 'color' })
const mask = (src: string): ProviderIconAsset => ({ src, kind: 'mask' })

const PROVIDER_ICONS: Record<string, ProviderIconAsset> = {
  'amazon-bedrock': color(bedrockColor),
  'ant-ling': color(lingColor),
  anthropic: mask(anthropic),
  atlassian: mask(atlassian),
  azure: color(azureColor),
  baseten: mask(baseten),
  // cerebras-color.svg and kimi-color.svg mix brand fills with `currentColor`, which turns black
  // inside `<img>` on dark themes; use their monochrome masks so both themes keep contrast.
  cerebras: mask(cerebras),
  cloudflare: color(cloudflareColor),
  'cloudflare-ai-gateway': color(cloudflareColor),
  'cloudflare-workers-ai': color(cloudflareColor),
  deepseek: color(deepseekColor),
  figma: color(figmaColor),
  fireworks: color(fireworksColor),
  github: mask(github),
  'github-copilot': mask(githubCopilot),
  google: color(googleColor),
  'google-ai-ultra': color(geminiColor),
  'google-vertex': color(vertexaiColor),
  groq: mask(groq),
  huggingface: color(huggingfaceColor),
  'kimi-coding': mask(kimi),
  linear: mask(linear),
  meta: color(metaColor),
  minimax: color(minimaxColor),
  'minimax-cn': color(minimaxColor),
  mistral: color(mistralColor),
  moonshotai: mask(moonshot),
  'moonshotai-cn': mask(moonshot),
  notion: mask(notion),
  nvidia: color(nvidiaColor),
  openai: mask(openai),
  'openai-codex': mask(openai),
  opencode: mask(opencode),
  'opencode-go': mask(opencode),
  openrouter: mask(openrouter),
  'qwen-token-plan': color(qwenColor),
  'qwen-token-plan-cn': color(qwenColor),
  'qwen-token-plan-individual': color(qwenColor),
  'qwen-token-plan-individual-cn': color(qwenColor),
  sentry: mask(sentry),
  stripe: mask(stripe),
  supabase: color(supabaseColor),
  together: color(togetherColor),
  vercel: mask(vercel),
  'vercel-ai-gateway': mask(vercel),
  xai: mask(xai),
  xiaomi: mask(xiaomiMimo),
  'xiaomi-token-plan-ams': mask(xiaomiMimo),
  'xiaomi-token-plan-cn': mask(xiaomiMimo),
  'xiaomi-token-plan-sgp': mask(xiaomiMimo),
  zai: mask(zai),
  'zai-coding-cn': mask(zai),
}

export function providerIcon(providerId: string): ProviderIconAsset | undefined {
  const key = providerId.trim().toLowerCase()
  return Object.hasOwn(PROVIDER_ICONS, key) ? PROVIDER_ICONS[key] : undefined
}
