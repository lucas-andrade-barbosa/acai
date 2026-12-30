// On the download page: puts the visitor's own system forward, and after a download shows how to install that file.
// The browser says which system it is, and that answer stays on this page.
{
  const ua = navigator.userAgent
  // an iPad says it is a Mac, but no Mac has a touch screen
  const system = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iphone' : /Android/.test(ua) ? 'android' : /Macintosh/.test(ua) ? 'mac' : /Linux/.test(ua) ? 'linux' : 'windows'
  for (const row of document.querySelectorAll('.system')) row.classList.toggle('yours', row.dataset.system === system)
  document.querySelector('.systems').addEventListener('click', (e) => {
    const steps = document.getElementById(e.target.closest('a[data-steps]')?.dataset.steps)
    if (!steps) return
    for (const other of document.querySelectorAll('.how')) other.classList.toggle('now', other === steps)
    steps.scrollIntoView({ block: 'center' })
  })
}
