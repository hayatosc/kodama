import { beforeEach } from 'vite-plus/test'

beforeEach(async () => {
  const deadline = Date.now() + 10_000
  while (document.body.classList.contains('sb-show-nopreview') && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 50))
})

const settled = document.createElement('style')
settled.textContent = `*, *::before, *::after {
  transition: none !important;
  animation: none !important;
}`
document.head.append(settled)
