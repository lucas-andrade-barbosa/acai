/** The one stylesheet, served by this server: the pages load nothing from anywhere else and run no scripts. */
export const STYLE = `
:root { color-scheme: light dark; --bg: #faf8fb; --raised: #ffffff; --ink: #211d26; --ink-2: #5c5565; --line: #e3dee8; --accent: #6d2f8f; --accent-ink: #ffffff; --danger: #a3172f; --soft: #f1ecf4; --mark: #facc1566; --mark-soft: #facc1566; }
@media (prefers-color-scheme: dark) { :root { --bg: #1d1b20; --raised: #27242b; --ink: #f1eef4; --ink-2: #bdb6c6; --line: #3a3640; --accent: #c693e2; --accent-ink: #231029; --danger: #ff8fa0; --soft: #312d37; --mark: #facc1520; --mark-soft: #facc1514; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 16px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; overflow-wrap: anywhere; }
a { color: var(--accent); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.skip { position: absolute; left: -999px; top: 0; background: var(--raised); padding: .5rem 1rem; z-index: 1; }
.skip:focus { left: .5rem; top: .5rem; }
header.site { display: flex; flex-wrap: wrap; gap: .75rem 1.25rem; align-items: center; justify-content: space-between; padding: .75rem 1.25rem; border-bottom: 1px solid var(--line); }
header.site nav { display: flex; flex-wrap: wrap; gap: 1rem; align-items: center; }
header.site form button { margin-top: 0; }
.brand { font-weight: 650; text-decoration: none; color: var(--ink); }
main { max-width: 46rem; margin: 0 auto; padding: 1.5rem 1.25rem 4rem; }
h1 { font-size: 1.65rem; line-height: 1.3; margin: 0 0 1rem; }
h2 { font-size: 1.2rem; margin: 2rem 0 .75rem; }
h3 { font-size: 1.05rem; margin: 1.5rem 0 .5rem; }
.muted { color: var(--ink-2); font-size: .9rem; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.card { background: var(--raised); border: 1px solid var(--line); border-radius: .75rem; padding: 1rem 1.25rem; margin: 0 0 1rem; }
label { display: block; font-size: .9rem; font-weight: 600; margin: .75rem 0 .25rem; }
input:not([type=checkbox]):not([type=hidden]), select, textarea { width: 100%; max-width: 28rem; font: inherit; color: inherit; background: var(--raised); border: 1px solid var(--line); border-radius: .5rem; padding: .45rem .7rem; }
textarea { max-width: 100%; min-height: 5rem; }
button { font: inherit; font-weight: 600; cursor: pointer; background: var(--accent); color: var(--accent-ink); border: 0; border-radius: 999px; padding: .4rem 1.1rem; margin-top: .75rem; }
button.quiet { background: var(--soft); color: var(--ink); }
button.danger { background: transparent; color: var(--danger); border: 1px solid currentColor; }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
.alert { border-left: 4px solid var(--danger); }
.ok { border-left: 4px solid var(--accent); }
.resolved { opacity: .7; }
.body { white-space: pre-wrap; margin: .25rem 0; }
.actions { display: flex; flex-wrap: wrap; gap: .5rem; }
.actions button { margin-top: .25rem; font-size: .85rem; padding: .2rem .8rem; }
.chip { display: inline-block; background: var(--soft); border-radius: 999px; padding: 0 .6rem; font-size: .8rem; }
.table { overflow-x: auto; position: relative; }
/* a wide table scrolls; its words are not cut in half */
.table table { overflow-wrap: break-word; }
.nowrap { white-space: nowrap; }
input[type=checkbox] { margin-right: .4rem; }
fieldset { border: 0; margin: 1rem 0; padding: 0; min-width: 0; } legend { font-size: .9rem; font-weight: 600; padding: 0; }
fieldset label { font-weight: 400; overflow-wrap: anywhere; } .table + form.card { margin-top: 1rem; }
th[scope=row] { font-weight: 500; }
td select { width: auto; }
table { border-collapse: collapse; width: 100%; font-size: .92rem; }
th, td { text-align: left; padding: .4rem .6rem; border-bottom: 1px solid var(--line); vertical-align: middle; }
td form { display: inline; }
td button { margin-top: 0; }
pre { overflow-x: auto; background: var(--soft); padding: .75rem 1rem; border-radius: .5rem; }
code { background: var(--soft); border-radius: .25rem; padding: 0 .25rem; }
pre code { padding: 0; }
blockquote { margin: 1rem 0; padding-left: 1rem; border-left: 3px solid var(--line); color: var(--ink-2); }
ul.tasks { list-style: none; padding-left: .25rem; }
ul.tasks p { display: inline; }
li > p { margin: .15rem 0; }
.doc th, .doc td { border: 1px solid var(--line); vertical-align: top; min-width: 6rem; }
.doc th { background: var(--soft); --mark: var(--mark-soft); }
.doc mark { background: var(--mark); color: inherit; border-radius: 2px; }
.doc td > p, .doc th > p { margin: 0; }
.transcript { list-style: none; padding: 0; }
.transcript li { margin: 0 0 .6rem; }
.transcript time { color: var(--ink-2); font-size: .85rem; font-variant-numeric: tabular-nums; margin-right: .5rem; }
`
