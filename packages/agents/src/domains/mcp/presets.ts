import type { McpPresetEnv } from '../../env.ts'

interface McpPreset {
  id: string
  name: string
  description: string
  icon: string
  endpoint: string
  oauth?: {
    issuer: string
    authorizationEndpoint: string
    tokenEndpoint: string
    defaultMethods: readonly ('client_secret_post' | 'client_secret_basic')[]
    clientIdEnv: keyof McpPresetEnv
    clientSecretEnv: keyof McpPresetEnv
  }
}

export const MCP_PRESETS: readonly McpPreset[] = [
  {
    id: 'github',
    name: 'GitHub',
    description: 'リポジトリ、Issue、プルリクエストを操作します。',
    icon: 'github',
    endpoint: 'https://api.githubcopilot.com/mcp/',
    oauth: {
      issuer: 'https://github.com/login/oauth',
      authorizationEndpoint: 'https://github.com/login/oauth/authorize',
      tokenEndpoint: 'https://github.com/login/oauth/access_token',
      defaultMethods: ['client_secret_post', 'client_secret_basic'],
      clientIdEnv: 'GITHUB_MCP_CLIENT_ID',
      clientSecretEnv: 'GITHUB_MCP_CLIENT_SECRET',
    },
  },
  {
    id: 'linear',
    name: 'Linear',
    description: 'Issue やプロジェクトを管理します。',
    icon: 'linear',
    endpoint: 'https://mcp.linear.app/mcp',
  },
  {
    id: 'notion',
    name: 'Notion',
    description: 'ページを検索し、内容を編集します。',
    icon: 'notion',
    endpoint: 'https://mcp.notion.com/mcp',
  },
  {
    id: 'vercel',
    name: 'Vercel',
    description: 'デプロイ状況やログを確認します。',
    icon: 'vercel',
    endpoint: 'https://mcp.vercel.com/',
  },
  {
    id: 'supabase',
    name: 'Supabase',
    description: 'データベースを検索・更新します。',
    icon: 'supabase',
    endpoint: 'https://mcp.supabase.com/mcp',
  },
  {
    id: 'figma',
    name: 'Figma',
    description: 'デザインやコンポーネントを参照します。',
    icon: 'figma',
    endpoint: 'https://mcp.figma.com/mcp',
  },
  {
    id: 'sentry',
    name: 'Sentry',
    description: 'エラーの原因や影響範囲を調べます。',
    icon: 'sentry',
    endpoint: 'https://mcp.sentry.dev/mcp',
  },
  {
    id: 'atlassian',
    name: 'Atlassian',
    description: 'Jira の課題や Confluence のページを管理します。',
    icon: 'atlassian',
    endpoint: 'https://mcp.atlassian.com/v2/mcp',
  },
  {
    id: 'stripe',
    name: 'Stripe',
    description: '顧客や決済、請求書を管理します。',
    icon: 'stripe',
    endpoint: 'https://mcp.stripe.com/',
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare',
    description: 'DNS や Workers の設定を管理します。',
    icon: 'cloudflare',
    endpoint: 'https://mcp.cloudflare.com/mcp',
  },
]

export function alternatePresetEndpoint(preset: McpPreset): string {
  const { endpoint } = preset
  return endpoint.endsWith('/') ? endpoint.slice(0, -1) : `${endpoint}/`
}

const presetsByUrl = new Map<string, McpPreset>()
for (const preset of MCP_PRESETS) {
  presetsByUrl.set(preset.endpoint, preset)
  presetsByUrl.set(alternatePresetEndpoint(preset), preset)
}

export function findMcpPreset(endpoint: string): McpPreset | undefined {
  const url = URL.parse(endpoint)
  if (!url) return undefined
  return presetsByUrl.get(url.href)
}
