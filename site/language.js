// Opens the page in the language of the visitor's browser, Portuguese or English. It runs before anything is drawn.
// Who picks the other language in the menu stays with it: the choice is kept in the browser and nowhere else.
{
  const here = document.documentElement.lang === 'pt-BR' ? 'pt' : 'en'
  const spoken = navigator.languages.map((l) => l.slice(0, 2).toLowerCase())
  let wanted = spoken.find((l) => l === 'pt' || l === 'en') ?? 'en'
  // a page in Portuguese stays as it is for who also reads Portuguese
  if (here === 'pt' && spoken.includes('pt')) wanted = 'pt'
  try { wanted = localStorage.getItem('language') ?? wanted } catch { /* the browser keeps nothing: only its language counts */ }
  // inside the website people go where they clicked, and search engines have to find both languages
  const arrived = !document.referrer.startsWith(`${location.origin}/`) && !/bot|crawl|spider|google|lighthouse/i.test(navigator.userAgent)
  const twin = document.querySelector(`link[hreflang^="${wanted}"]`)
  if (arrived && wanted !== here && twin) location.replace(new URL(twin.href).pathname + location.search + location.hash)
  document.addEventListener('click', (e) => {
    const link = e.target.closest('nav a[hreflang]')
    if (link) try { localStorage.setItem('language', link.hreflang.slice(0, 2)) } catch { /* the same */ }
  })
}
