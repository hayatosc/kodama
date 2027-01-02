export function launchMcpAuthorization(url: string): void {
  const popup = window.open('about:blank', '_blank', 'popup=yes,width=560,height=720')
  if (popup) {
    popup.opener = null
    popup.name = 'kodama_mcp_oauth'
  }
  const link = (popup ?? window).document.createElement('a')
  link.href = url
  link.rel = 'noreferrer noopener'
  link.click()
}
