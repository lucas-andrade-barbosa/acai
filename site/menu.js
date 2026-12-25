// On a phone, choosing a link of the menu closes it.
document.getElementById('menu').addEventListener('click', (e) => { if (e.target.closest('a')) e.currentTarget.hidePopover?.() })
