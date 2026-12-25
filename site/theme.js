// The website is light. For the visitor with the Dark Reader extension turned on, it shows its own dark look
// instead of being repainted, and asks the extension to leave the page alone.
{
  const root = document.documentElement
  const pictures = () => { for (const s of document.querySelectorAll('source[data-dark]')) s.media = s.dataset.dark }
  const look = () => {
    if (root.dataset.darkreaderScheme !== 'dark') return
    seen.disconnect()
    root.classList.add('dark')
    document.querySelector('meta[name=theme-color]').content = '#1c191f'
    document.head.append(Object.assign(document.createElement('meta'), { name: 'darkreader-lock' }))
    pictures()
    // while the page is still arriving: each picture as soon as it is there
    if (document.readyState === 'loading') {
      const rest = new MutationObserver(pictures)
      rest.observe(root, { childList: true, subtree: true })
      addEventListener('DOMContentLoaded', () => { rest.disconnect(); pictures() })
    }
  }
  const seen = new MutationObserver(look)
  seen.observe(root, { attributeFilter: ['data-darkreader-scheme'] })
  look()
}
