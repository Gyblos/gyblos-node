# Harbor rota

Adds up the paid hours of the harbor crew from a list of shifts.

- `src/clock.ts` reads times and measures the time between them.
- `src/shift.ts` reads one shift and takes the break out of it.
- `src/report.ts` adds up the shifts of each person.

Node 24 runs the TypeScript files as they are. Run the tests with `npm test`.
