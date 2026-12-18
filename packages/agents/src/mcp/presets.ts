export const MCP_PRESETS = [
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
] as const

export function findMcpPreset(endpoint: string) {
  const url = URL.parse(endpoint)?.href
  return MCP_PRESETS.find((preset) => url === preset.endpoint || `${url}/` === preset.endpoint)
}
