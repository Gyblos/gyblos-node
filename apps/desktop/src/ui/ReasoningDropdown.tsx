import {
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';
import type { ReasoningSupport } from '@gyblos/protocol/models';

import { reasoningLabel } from './chat-reasoning';
import { Dropdown } from './Dropdown';
import { Brain, Check } from './Icons';
import { Button, MenuItem } from './UI';

const COST_HINT = 'Thinking costs more output tokens.';

export function ReasoningDropdown({
  support,
  value,
  onChange,
}: {
  support: Readonly<ReasoningSupport>;
  value: ReasoningLevel;
  onChange: (value: ReasoningLevel) => void;
}) {
  const [only, ...others] = support.levels.filter(
    (level) => level !== REASONING_LEVELS.OFF,
  );
  if (!only) return null;
  const thinking = value !== REASONING_LEVELS.OFF;
  if (!others.length && support.levels.includes(REASONING_LEVELS.OFF))
    return (
      <Button
        className="preview-thinking"
        aria-label="Thinking"
        aria-pressed={thinking}
        title={
          (thinking ? 'Turn off thinking. ' : 'Turn on thinking. ') + COST_HINT
        }
        onClick={() => onChange(thinking ? REASONING_LEVELS.OFF : only)}
      >
        <Brain size={16} aria-hidden="true" />
        <span>Thinking</span>
      </Button>
    );
  return (
    <Dropdown
      label={'Choose thinking level: ' + reasoningLabel(value)}
      menuTitle="Thinking"
      className={
        thinking ? 'preview-thinking preview-thinking--on' : 'preview-thinking'
      }
      panelClassName="ui-thinking-menu"
      trigger={
        <>
          <Brain size={16} aria-hidden="true" />
          <span>{reasoningLabel(value)}</span>
        </>
      }
    >
      {(close) => (
        <>
          <p className="ui-help-text preview-thinking-hint">{COST_HINT}</p>
          {support.levels.map((level) => (
            <MenuItem
              key={level}
              role="menuitemradio"
              label={reasoningLabel(level)}
              checked={value === level}
              trailing={value === level && <Check size={16} />}
              onClick={() => {
                close();
                onChange(level);
              }}
            />
          ))}
        </>
      )}
    </Dropdown>
  );
}
