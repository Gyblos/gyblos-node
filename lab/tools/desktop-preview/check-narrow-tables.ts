const maxAttempts = 200;
const pollMs = 50;
const maxRowPx = 100;

export async function checkNarrowTable(label: string, headings: string[]) {
  const region = () =>
    document.querySelector<HTMLElement>(
      '.ui-table-region[aria-label="' + label + '"]',
    );
  for (let i = 0; i < maxAttempts && !region(); i++)
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  const table = region();
  if (!table) throw new Error('Missing ' + label);
  await document.fonts.ready;
  const cells = (row: Element) =>
    Array.from(row.children)
      .map((cell) => cell.getBoundingClientRect())
      .filter((box) => box.width > 1);
  const head = table.querySelector('thead tr');
  if (!head) throw new Error('Missing headings');
  const columns = cells(head);
  const shown = Array.from(head.children)
    .filter((cell) => cell.getBoundingClientRect().width > 1)
    .map((cell) => cell.textContent);
  if (shown.join() !== headings.join())
    throw new Error('Wrong headings: ' + shown.join());
  const rows = Array.from(table.querySelectorAll('tbody tr'));
  if (!rows.length) throw new Error('Missing rows');
  for (const row of rows) {
    if (row.getBoundingClientRect().height > maxRowPx)
      throw new Error('A row is stacked: ' + row.textContent);
    const boxes = cells(row);
    if (boxes.length !== columns.length)
      throw new Error('A row does not match the headings: ' + row.textContent);
    boxes.forEach((box, index) => {
      if (Math.abs(box.left - (columns[index]?.left ?? 0)) > 1)
        throw new Error('Column ' + index + ' is not aligned');
    });
  }
  if (table.scrollWidth > table.clientWidth + 1)
    throw new Error('The table scrolls sideways');
  document.documentElement.dataset.probePassed = 'yes';
}
