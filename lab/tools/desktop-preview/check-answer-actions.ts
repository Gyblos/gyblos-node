export async function checkAnswerActions(scenario: string) {
  const maxAttempts = 200;
  const pollMs = 40;
  const inputSettleMs = 50;
  const controlPx = 24;
  const savedModel = 'Qwen3 0.6B';
  const selectedModel = 'Qwen3 30B-A3B';
  const disabledOpacity = '0.4';
  async function waitFor<T>(
    read: () => T | null | undefined | false,
    reason: string,
  ): Promise<T> {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const value = read();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    throw new Error(reason);
  }
  const answers = () =>
    Array.from(document.querySelectorAll<HTMLElement>('.chat-answer'));
  const actions = (answer: HTMLElement) =>
    Array.from(
      answer.querySelectorAll<HTMLElement>('.answer-actions .ui-icon-button'),
    );
  const opacity = (element: Element) => getComputedStyle(element).opacity;

  if (scenario === 'spacing') {
    const approvedGapPx = 4;
    const buttons = await waitFor(() => {
      const found = document.querySelectorAll(
        '.chat-answer .answer-actions > button:not(.ui-icon-button)',
      );
      return found.length > 1 && [...found];
    }, 'The turn has fewer than two text buttons');
    const [first, second] = buttons.map((item) => item.getBoundingClientRect());
    if (!first || !second || second.left - first.right !== approvedGapPx)
      throw new Error('The buttons of a turn that needs attention touch');
    document.documentElement.dataset.probePassed = 'yes';
    return;
  }
  if (scenario === 'held-enter') {
    const input = await waitFor(
      () =>
        document.querySelector<HTMLTextAreaElement>(
          'textarea[aria-label="Your message"]:not(:disabled)',
        ),
      'The composer is missing',
    );
    input.focus();
    document.execCommand('insertText', false, 'A draft.');
    await new Promise((resolve) => setTimeout(resolve, inputSettleMs));
    const before = answers().length;
    const enter = (repeat: boolean) =>
      input.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          repeat,
          bubbles: true,
          cancelable: true,
        }),
      );
    enter(true);
    await new Promise((resolve) => setTimeout(resolve, inputSettleMs));
    if (input.value !== 'A draft.' || answers().length !== before)
      throw new Error('A held Enter sent the draft');
    enter(false);
    await waitFor(() => answers().length > before, 'One Enter sent nothing');
    document.documentElement.dataset.probePassed = 'yes';
    return;
  }
  if (answers().length < 2) {
    const input = await waitFor(
      () =>
        document.querySelector<HTMLTextAreaElement>(
          'textarea[aria-label="Your message"]:not(:disabled)',
        ),
      'The composer is missing',
    );
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      'value',
    )?.set;
    if (!setter) throw new Error('Missing textarea setter');
    setter.call(input, 'Say it again.');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, inputSettleMs));
    input.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      }),
    );
  }
  await waitFor(
    () =>
      answers().length >= 2 &&
      answers().every((answer) => answer.querySelector('.answer-actions')),
    'The conversation has fewer than two answers',
  );
  const list = answers();
  const latest = list[list.length - 1];
  const earlier = list.slice(0, -1);
  if (!latest || earlier.length === 0) throw new Error('Missing answers');

  if (scenario === 'label') {
    for (const answer of list) {
      const label = answer.querySelector<HTMLElement>('.pk-answer-model');
      if (!label) throw new Error('An answer lacks its model label');
      if (!label.querySelector('.model-mark'))
        throw new Error('The model label lacks its lab mark');
      const name = label
        .querySelector<HTMLElement>('.pk-answer-model-name')
        ?.textContent.trim();
      const expectedModel = answer === latest ? selectedModel : savedModel;
      if (name !== expectedModel)
        throw new Error(
          'An answer names ' + name + ' instead of ' + expectedModel,
        );
    }
  } else if (scenario === 'size') {
    for (const answer of list)
      for (const action of actions(answer)) {
        const box = action.getBoundingClientRect();
        if (
          Math.round(box.width) !== controlPx ||
          Math.round(box.height) !== controlPx
        )
          throw new Error(
            'An answer action is ' + box.width + ' by ' + box.height + ' px',
          );
      }
  } else if (scenario === 'disabled') {
    const target = latest.querySelector<HTMLButtonElement>(
      '.answer-actions .ui-icon-button',
    );
    if (!target) throw new Error('Missing a latest answer action');
    target.disabled = true;
    actions(latest)[1]?.focus();
    await waitFor(
      () => opacity(target) === disabledOpacity,
      'A disabled answer action on the latest answer looks enabled',
    );
  } else if (scenario === 'reveal') {
    for (const answer of list) {
      const model = answer.querySelector('.pk-answer-model');
      if (!model || opacity(model) !== '1')
        throw new Error('An answer hides its model');
      const figures = answer.querySelector('.preview-response-summary');
      for (const part of [...actions(answer), ...(figures ? [figures] : [])])
        if (opacity(part) !== '0')
          throw new Error('An answer shows more than its model at rest');
    }
    const first = earlier[0];
    if (!first) throw new Error('Missing an earlier answer');
    const target = actions(first)[0];
    if (!target) throw new Error('Missing an earlier answer action');
    target.focus();
    await waitFor(
      () => opacity(target) === '1',
      'Keyboard focus does not reveal the answer actions',
    );
    target.blur();
    await waitFor(
      () => opacity(target) === '0',
      'Leaving the answer keeps its actions visible',
    );
  } else {
    throw new Error('Unknown scenario: ' + scenario);
  }
  document.documentElement.dataset.probePassed = 'yes';
}
