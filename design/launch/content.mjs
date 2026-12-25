// What is on the screens of the pictures. All of it is invented: the people, the ferry and the words. No name of a company, no address.
// The meetings are of a small team that is building the booking page of a ferry.

/** the transcript of the main note: who speaks (null is the person at the computer), seconds from the start, words */
export const TALK = [
  [null, 4, 'Morning, everyone. Let’s settle the booking page today, so Ines can start drawing.'],
  ['Theo', 11, 'I sat at the ticket desk on Saturday. Almost nobody asks for a seat. They ask when the last boat back is.'],
  ['Ines', 21, 'So the return time should be on the first screen, before anything about seats.'],
  [null, 28, 'Agreed. The last boat back goes at the top, in large type.'],
  ['Nora', 35, 'Can we also drop the account step? People book once a year. They won’t remember a password.'],
  ['Theo', 44, 'If there’s no account, how do they change a ticket?'],
  ['Nora', 50, 'With a link in the confirmation email. The desk already does it by hand.'],
  [null, 58, 'Good. No account for the first version, and a link to change the ticket.'],
  ['Ines', 66, 'I need the winter timetable to draw this with real times. Who has it?'],
  ['Theo', 73, 'I do. You’ll have it by Thursday.'],
  ['Nora', 79, 'One thing is still open: do we sell bike spaces on the new page too, or only at the ticket desk?'],
  [null, 87, 'Let’s ask the crew first. I’ll go and talk to them on the pier tomorrow morning.'],
]
/** numbers are lines of TALK, which the note and the answer point to */
export const NOTE = {
  title: 'Booking page kickoff', at: '2026-11-17T10:00', people: ['Nora', 'Theo', 'Ines'], folder: 'Booking page', tags: ['Design'],
  ai: [
    ['h', 'Decisions'],
    ['li', 'The time of the last boat back goes at the top of the first screen, in large type.', [2, 3]],
    ['li', 'No account in the first version: a link in the email changes the ticket.', [6, 7]],
    ['h', 'What we heard at the ticket desk'],
    ['li', 'Almost nobody asks for a seat. They ask when the last boat back is.', [1]],
    ['li', 'People book once a year and don’t remember a password.', [4]],
    ['h', 'Next steps'],
    ['todo', 'Theo sends the winter timetable to Ines by Thursday.', [9]],
    ['todo', 'Ines draws the first screen with real times.', [2, 8]],
    ['todo', 'Ask the crew about bike spaces on the pier tomorrow.', [11]],
    ['h', 'Open questions'],
    ['li', 'Are bike spaces sold on the page, or only at the ticket desk?', [10]],
  ],
  mine: ['last boat back = first thing on the page', 'no passwords!', 'Theo has the winter timetable', 'bikes: ask the crew'],
}
export const OTHERS = [
  { title: 'Seat map: first drawings', at: '2026-11-16T14:30', people: ['Ines'], folder: 'Booking page', tags: ['Design'], ai: [['h', 'Decisions'], ['li', 'The seat map comes after the times, and can be skipped.'], ['h', 'Next steps'], ['todo', 'Ines tries the map on a small phone.']] },
  { title: 'A morning at the ticket desk', at: '2026-11-14T09:00', people: ['Theo'], folder: 'Interviews', tags: ['Research'], ai: [['h', 'What people asked'], ['li', 'When the last boat back leaves.'], ['li', 'Whether a bike can go on board, and what it costs.'], ['li', 'Where to wait when it rains.']] },
  { title: 'Interview: a commuter with a bike', at: '2026-11-12T17:30', people: ['Theo'], folder: 'Interviews', tags: ['Research'], ai: [['h', 'What we heard'], ['li', 'She takes the first boat every day, and checks the times on a paper card in her wallet.'], ['li', 'She would pay for a bike space online if it were kept for her until departure.']] },
  { title: 'Weekly check-in', at: '2026-11-10T09:30', people: ['Nora', 'Theo', 'Ines'], folder: 'Weekly', tags: [], ai: [['h', 'Next steps'], ['todo', 'Nora books the room for the kickoff.']] },
]
export const FOLDERS = ['Booking page', 'Interviews', 'Weekly']
/** a conversation about all the notes. `[n]` in the answer is the n-th source: the title of a note, a line of TALK or null, and the words */
export const CHAT = {
  title: 'What do we know about bikes?',
  question: 'What do we know so far about taking bikes on board?',
  answer: [
    'It comes up in three meetings, and there is no decision yet.',
    '',
    '- At the ticket desk, people ask whether a bike can go on board and what it costs. [1]',
    '- A commuter would pay for a space online, if it were kept for her until departure. [2]',
    '- In the kickoff, the team left it open: sold online, or only at the desk. [3]',
    '',
    '**Next step:** ask the crew on the pier, before Ines draws that part. [4]',
  ].join('\n'),
  sources: [['A morning at the ticket desk', null, 'Whether a bike can go on board, and what it costs.'], ['Interview: a commuter with a bike', null, 'She would pay for a bike space online if it were kept for her until departure.'], ['Booking page kickoff', 10], ['Booking page kickoff', 11]],
}
