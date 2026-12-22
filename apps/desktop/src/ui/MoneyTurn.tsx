import { BUTTON_VARIANT } from './constants';
import {
  MONEY_TURN_ACTION,
  type MoneyTurnAction,
  type MoneyTurnView,
} from './money-turn';
import { Notice } from './Notice';
import { Button } from './UI';

export function MoneyTurn({
  view,
  separateDraft,
  onCheckChannels,
  onSellers,
  onEdit,
}: {
  view: MoneyTurnView;
  separateDraft: boolean;
  onCheckChannels?: () => void;
  onSellers: () => void;
  onEdit: () => void;
}) {
  const buttons: Record<MoneyTurnAction, { label: string; run?: () => void }> =
    {
      [MONEY_TURN_ACTION.CHANNELS]: {
        label: 'Check channels',
        run: onCheckChannels,
      },
      [MONEY_TURN_ACTION.SELLERS]: {
        label: 'Choose another seller',
        run: onSellers,
      },
      [MONEY_TURN_ACTION.EDIT]: {
        label: separateDraft ? 'Edit in new chat' : 'Edit question',
        run: onEdit,
      },
    };
  return (
    <>
      <Notice>{view.text}</Notice>
      <div className="answer-actions">
        {view.actions.map((action) => (
          <Button
            key={action}
            variant={BUTTON_VARIANT.SECONDARY}
            onClick={buttons[action].run}
          >
            {buttons[action].label}
          </Button>
        ))}
      </div>
    </>
  );
}
